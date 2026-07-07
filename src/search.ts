import type TagSearchPlugin from './main';
import { SearchResult } from './types';

const BLOCK_SPLIT_REGEX = /(\r?\n)[ \t]*(\r?\n)/g;

interface Block {
    text: string;
    startOffset: number;
}

interface ParsedTerm {
    text: string;       // lowercase, stripped of decorators
    negated: boolean;   // starts with -
    exact: boolean;     // was wrapped in "..."
}

interface ParsedGroup {
    terms: ParsedTerm[]; // AND within group
}

export interface ParsedQuery {
    groups: ParsedGroup[]; // OR across groups
}

/**
 * Tokenise a raw query string into tokens, respecting "quoted phrases".
 */
function tokenise(raw: string): string[] {
    const tokens: string[] = [];
    let i = 0;
    while (i < raw.length) {
        if (/\s/.test(raw[i])) { i++; continue; }

        if (raw[i] === '"') {
            const end = raw.indexOf('"', i + 1);
            if (end === -1) {
                tokens.push(raw.substring(i));
                break;
            }
            tokens.push(raw.substring(i, end + 1));
            i = end + 1;
        } else {
            let j = i + 1;
            while (j < raw.length && !/\s/.test(raw[j])) j++;
            tokens.push(raw.substring(i, j));
            i = j;
        }
    }
    return tokens;
}

/**
 * Parse a query string into an OR-of-AND-groups structure.
 *
 * Syntax:
 *   term1 term2        → AND (space-separated)
 *   term1 OR term2     → OR  (literal word OR between terms/groups)
 *   -term              → NOT (block must NOT contain this)
 *   "exact phrase"     → phrase match (not split further)
 *
 * Example:  日語 動詞 OR 中文 -語法
 *   Group 1: [日語 AND 動詞]
 *   Group 2: [中文 AND NOT 語法]
 */
export function parseQuery(query: string): ParsedQuery {
    const groups: ParsedGroup[] = [];
    const orParts = query.split(/\bOR\b/);

    for (const part of orParts) {
        const tokens = tokenise(part.trim());
        const terms: ParsedTerm[] = [];

        for (const tok of tokens) {
            if (tok.length === 0) continue;

            let negated = false;
            let exact = false;
            let text = tok;

            if (text.startsWith('-') && text.length > 1) {
                negated = true;
                text = text.substring(1);
            }

            if (text.startsWith('"') && text.endsWith('"') && text.length > 1) {
                exact = true;
                text = text.slice(1, -1);
            }

            text = text.toLowerCase().trim();
            if (text.length > 0) {
                terms.push({ text, negated, exact });
            }
        }

        if (terms.length > 0) {
            groups.push({ terms });
        }
    }

    return { groups };
}

/**
 * Return all non-negated term texts (used for highlighting in view.ts).
 */
export function parseTerms(query: string): string[] {
    const pq = parseQuery(query);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const g of pq.groups) {
        for (const t of g.terms) {
            if (!t.negated && !seen.has(t.text)) {
                seen.add(t.text);
                result.push(t.text);
            }
        }
    }
    return result;
}

// Characters that can appear inside an Obsidian tag name (letters/digits of any
// language, plus _ - and the / hierarchy separator).
const TAG_NAME_CHAR = /[\p{L}\p{N}_/-]/u;

/**
 * Whether `block` contains `term`.
 * - Plain (non-#) terms: substring match (unchanged).
 * - Tag terms (start with #): must match a WHOLE tag, so searching `#日语と`
 *   no longer matches the unrelated tag `#日语という`. A trailing `/` is treated
 *   as a boundary, so a parent tag still matches its nested children
 *   (`#日语` matches `#日语/写作`) — standard Obsidian behaviour.
 */
function termInBlock(blockLower: string, termText: string): boolean {
    if (!termText.startsWith('#')) {
        return blockLower.includes(termText);
    }
    let from = 0;
    for (;;) {
        const idx = blockLower.indexOf(termText, from);
        if (idx === -1) return false;
        const next = blockLower[idx + termText.length];
        // Boundary = end of block, a hierarchy '/', or any non-tag character.
        if (next === undefined || next === '/' || !TAG_NAME_CHAR.test(next)) {
            return true;
        }
        from = idx + 1;
    }
}

/**
 * Check whether a block matches a parsed query.
 * Block matches if ANY OR-group matches.
 * Group matches if ALL its terms match (AND + NOT).
 */
function blockMatchesQuery(blockLower: string, pq: ParsedQuery): boolean {
    return pq.groups.some(group =>
        group.terms.every(term => {
            const contains = termInBlock(blockLower, term.text);
            return term.negated ? !contains : contains;
        })
    );
}

/**
 * Split file content into paragraph blocks (separated by blank lines).
 */
function splitIntoBlocks(content: string): Block[] {
    const blocks: Block[] = [];
    let blockStart = 0;

    BLOCK_SPLIT_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;

    const pushBlock = (rawStart: number, rawEnd: number) => {
        const raw = content.substring(rawStart, rawEnd);
        const text = raw.trim();
        if (!text) return;
        // Offset of the first non-whitespace char, so jump/flash skip the
        // leading blank line(s) and target the actual text.
        const lead = raw.length - raw.trimStart().length;
        blocks.push({ text, startOffset: rawStart + lead });
    };

    while ((match = BLOCK_SPLIT_REGEX.exec(content)) !== null) {
        pushBlock(blockStart, match.index);
        blockStart = match.index + match[0].length;
    }

    pushBlock(blockStart, content.length);

    return blocks;
}

/**
 * Search all markdown files in the vault for blocks matching the query.
 */
export async function performSearch(plugin: TagSearchPlugin, query: string): Promise<SearchResult[]> {
    const results: SearchResult[] = [];
    const pq = parseQuery(query);

    if (pq.groups.length === 0) return results;

    const allFiles = plugin.app.vault.getMarkdownFiles();

    const excludedStr = plugin.settings.excludedFolders || '';
    const excludes = excludedStr.split(/\r?\n/)
        .map(s => s.trim().replace(/\\/g, '/'))
        .filter(s => s.length > 0);

    const files = allFiles.filter(file => {
        if (excludes.length === 0) return true;
        return !excludes.some(ex => file.path.startsWith(ex));
    });

    for (const file of files) {
        try {
            // Normalise CRLF → LF so block offsets match the editor's document,
            // which Obsidian keeps in LF regardless of the file's on-disk endings.
            // Without this, jump offsets drift by one char per preceding line,
            // making later results in CRLF files land progressively off-target.
            const content = (await plugin.app.vault.cachedRead(file)).replace(/\r\n/g, '\n');
            const lowerContent = content.toLowerCase();

            // Quick file-level pre-filter: at least ONE OR-group must have
            // all its positive terms present in the file.
            const fileCouldMatch = pq.groups.some(group =>
                group.terms.filter(t => !t.negated).every(t => lowerContent.includes(t.text))
            );
            if (!fileCouldMatch) continue;

            const blocks = splitIntoBlocks(content);

            for (const block of blocks) {
                const lowerBlock = block.text.toLowerCase();
                if (blockMatchesQuery(lowerBlock, pq)) {
                    results.push({
                        file,
                        content: block.text,
                        matchStartIndex: block.startOffset,
                        matchEndIndex: block.startOffset + block.text.length,
                    });
                }
            }
        } catch (e) {
            console.error(`Error searching file ${file.path}:`, e);
        }
    }

    return results;
}
