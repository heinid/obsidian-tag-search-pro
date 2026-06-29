import { ItemView, WorkspaceLeaf, MarkdownRenderer, TFile, App, setIcon, MarkdownView, Editor } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { SearchResult } from './types';
import { performSearch, parseTerms } from './search';
import { TagAutocomplete } from './autocomplete';
import TagSearchPlugin from './main';
import { flashRange } from './flash';

// Obsidian's Editor wraps a CM6 EditorView at runtime (`cm`), but it isn't part
// of the public typings, so reach it through a narrow shape.
interface EditorWithCm { cm?: EditorView }
function getCmView(editor: Editor): EditorView | null {
    const cm = (editor as unknown as EditorWithCm).cm;
    return cm instanceof EditorView ? cm : null;
}

export const VIEW_TYPE_TAG_SEARCH = 'tag-search-view';

export class TagSearchView extends ItemView {
    private searchInputEl!: HTMLInputElement;
    private resultsContainerEl!: HTMLDivElement;
    private searchResults: SearchResult[] = [];
    private renderedCount: number = 0;
    private plugin: TagSearchPlugin;
    private appInstance: App;
    private autocomplete!: TagAutocomplete;

    constructor(leaf: WorkspaceLeaf, plugin: TagSearchPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.appInstance = plugin.app;
    }

    getViewType() { return VIEW_TYPE_TAG_SEARCH; }
    getDisplayText() { return 'Tag Search Pro'; }
    getIcon() { return 'search'; }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('tag-search-container');

        // Header
        const headerEl = container.createDiv({ cls: 'ts-header' });
        const searchWrapper = headerEl.createDiv({ cls: 'ts-search-wrapper' });
        setIcon(searchWrapper.createSpan({ cls: 'ts-search-icon' }), 'search');

        this.searchInputEl = searchWrapper.createEl('input', {
            type: 'text',
            placeholder: 'space=AND  OR  -NOT  "phrase"',
        });
        this.searchInputEl.addClass('ts-search-input');

        // Attach autocomplete to the search wrapper so the dropdown is positioned correctly
        this.autocomplete = new TagAutocomplete(this.appInstance, this.searchInputEl, searchWrapper);

        this.searchInputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                this.startSearch();
            }
        });

        // Results area
        this.resultsContainerEl = container.createDiv({ cls: 'ts-results-list' });
        this.renderEmptyState();
    }

    /** Called from outside (right-click menu or commands) to pre-fill and trigger search. */
    public searchFromOutside(query: string) {
        if (this.searchInputEl) {
            this.searchInputEl.value = query;
            this.startSearch();
        }
    }

    /** Called from command when no query: just open and focus the input. */
    public focusInput() {
        if (this.searchInputEl) {
            this.searchInputEl.focus();
            this.searchInputEl.select();
        }
    }

    private renderEmptyState() {
        this.resultsContainerEl.empty();
        const emptyEl = this.resultsContainerEl.createDiv({ cls: 'ts-empty-state' });
        setIcon(emptyEl.createDiv({ cls: 'ts-empty-icon' }), 'search');
        emptyEl.createDiv({
            text: 'Type tags or keywords above. Space between terms = AND search.',
            attr: { style: 'margin-top: 10px; color: var(--text-muted); text-align: center;' },
        });
    }

    private async startSearch() {
        const query = this.searchInputEl.value.trim();
        if (!query) return;

        this.resultsContainerEl.empty();
        this.resultsContainerEl.createDiv({ cls: 'ts-loading', text: 'Searching entire vault...' });

        this.searchResults = await performSearch(this.plugin, query);
        this.renderedCount = 0;

        this.resultsContainerEl.empty();

        if (this.searchResults.length === 0) {
            this.resultsContainerEl.createDiv({ cls: 'ts-no-results', text: 'No matches found.' });
            return;
        }

        this.resultsContainerEl.createEl('h4', {
            text: `${this.searchResults.length} result${this.searchResults.length === 1 ? '' : 's'} for "${query}"`,
            cls: 'ts-results-count',
        });

        await this.renderNextPage();
    }

    private async renderNextPage() {
        // Remove existing "Load More" button if any
        const existingContainer = this.resultsContainerEl.querySelector('.ts-load-more-container');
        if (existingContainer) existingContainer.remove();

        const PAGE_SIZE = 50;
        const pageResults = this.searchResults.slice(this.renderedCount, this.renderedCount + PAGE_SIZE);

        for (const result of pageResults) {
            const card = this.resultsContainerEl.createDiv({ cls: 'ts-result-card' });

            // Card header: filename + path + jump button
            const header = card.createDiv({ cls: 'ts-card-header' });

            const titleGroup = header.createDiv({ cls: 'ts-card-title-group' });
            titleGroup.createDiv({ text: result.file.basename, cls: 'ts-card-title' });
            titleGroup.createDiv({ text: result.file.parent?.path || '/', cls: 'ts-card-path' });

            const jumpBtn = header.createEl('button', {
                cls: 'ts-jump-btn',
                attr: { 'aria-label': 'Jump to exact location' },
            });
            setIcon(jumpBtn, 'forward');
            jumpBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.jumpToLocation(result.file, result.matchStartIndex, result.matchEndIndex);
            });

            // Card body: rendered markdown
            const body = card.createDiv({ cls: 'ts-card-body' });
            const preprocessed = this.preprocessColorSyntax(result.content);
            await MarkdownRenderer.render(
                this.appInstance,
                preprocessed,
                body,
                result.file.path,
                this
            );

            // Highlight search terms
            this.highlightKeywords(body, this.searchInputEl.value);

            // Intercept tag clicks inside the rendered block
            body.addEventListener('click', (e) => {
                const target = e.target as HTMLElement;

                if (target.matches('a.tag') || target.hasClass('tag')) {
                    e.preventDefault();
                    e.stopPropagation();
                    const tag = target.textContent;
                    if (tag) this.openBackgroundSearch(tag);
                    return;
                }

                // Let links, audio, and buttons handle themselves
                if (target.tagName === 'A' || target.tagName === 'AUDIO' || target.tagName === 'BUTTON') return;
            });

            this.renderedCount++;

            // Yield to main thread to prevent UI freezing (White Screen)
            // This gives the browser a chance to paint the cards one by one
            await new Promise(resolve => setTimeout(resolve, 0));
        }

        // If there are more results to show, append a "Load More" button
        if (this.renderedCount < this.searchResults.length) {
            const loadMoreContainer = this.resultsContainerEl.createDiv({ cls: 'ts-load-more-container' });
            const loadMoreBtn = loadMoreContainer.createEl('button', {
                text: `Load More (${this.searchResults.length - this.renderedCount} remaining)`,
                cls: 'ts-load-more-btn'
            });
            
            loadMoreBtn.addEventListener('click', () => {
                loadMoreBtn.textContent = 'Loading...';
                loadMoreBtn.disabled = true;
                this.renderNextPage();
            });
        }
    }

    /** Open a new background tab and search for the given query. */
    async openBackgroundSearch(query: string) {
        const { workspace } = this.appInstance;
        const leaf = workspace.getLeaf('tab');
        await leaf.setViewState({ type: VIEW_TYPE_TAG_SEARCH, active: false });

        if (leaf.view instanceof TagSearchView) {
            (leaf.view as TagSearchView).searchFromOutside(query);
        }
    }

    private async jumpToLocation(file: TFile, from: number, to: number) {
        const { workspace } = this.appInstance;
        const leaf = workspace.getLeaf(false);
        await leaf.openFile(file);

        const view = leaf.view;
        if (!(view instanceof MarkdownView)) return;

        const editor = view.editor;
        const fromPos = editor.offsetToPos(from);
        editor.setCursor(fromPos);
        editor.focus();

        // On a cold/first open the editor may not be laid out yet, so a single
        // scrollIntoView often does nothing (the classic "works on 2nd click").
        // Retry the scroll until the editor is measured, then flash the block.
        const cm = getCmView(editor);
        let tries = 0;
        const tick = () => {
            tries++;
            editor.scrollIntoView({ from: fromPos, to: editor.offsetToPos(to) }, true);
            const ready = !!cm && cm.contentDOM.isConnected && cm.contentDOM.offsetHeight > 0;
            if (ready && cm) {
                flashRange(cm, from, to);
                return;
            }
            if (!cm) return; // no CM access: scroll already attempted, give up on flash
            if (tries < 25) setTimeout(tick, 60);
        };
        tick();
    }

    async onClose() {
        this.autocomplete?.destroy();
    }

    /**
     * Convert ~={color}text=~ syntax to inline HTML spans before rendering,
     * to avoid greedy-match bugs in third-party color post-processors.
     */
    private preprocessColorSyntax(content: string): string {
        // Color name is everything up to "|" or "}"; an optional "|fn:id"
        // metadata segment must be dropped so it never leaks into the CSS color.
        return content.replace(/~=\{([^}|]+)(?:\|[^}]*)?\}([\s\S]*?)=~/g, '<span style="color:$1">$2</span>');
    }

    private highlightKeywords(container: HTMLElement, query: string) {
        // Extract all terms including tags
        const terms = parseTerms(query)
            .map(t => t.toLowerCase());

        if (terms.length === 0) return;

        // TreeWalker to visit all visible text nodes
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => {
                const parent = node.parentElement;
                if (!parent) return NodeFilter.FILTER_REJECT;
                if (parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE') return NodeFilter.FILTER_REJECT;
                if (parent.hasClass('ts-highlight')) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        const nodesToProcess: Text[] = [];
        let node: Node | null;
        while ((node = walker.nextNode())) {
            nodesToProcess.push(node as Text);
        }

        // Process sequentially
        for (const textNode of nodesToProcess) {
            let content = textNode.nodeValue || '';
            let lowerContent = content.toLowerCase();

            let firstMatchTerm = '';
            let firstMatchIndex = -1;

            for (const term of terms) {
                const idx = lowerContent.indexOf(term);
                if (idx !== -1 && (firstMatchIndex === -1 || idx < firstMatchIndex)) {
                    firstMatchIndex = idx;
                    firstMatchTerm = term;
                }
            }

            if (firstMatchIndex !== -1) {
                const termLen = firstMatchTerm.length;
                const matchedText = content.substring(firstMatchIndex, firstMatchIndex + termLen);
                
                textNode.splitText(firstMatchIndex);
                const matchNode = textNode.nextSibling as Text;
                const afterNode = matchNode.splitText(termLen);

                const span = document.createElement('span');
                span.className = 'ts-highlight';
                span.textContent = matchedText;
                matchNode.parentNode?.replaceChild(span, matchNode);

                if (afterNode) {
                    nodesToProcess.push(afterNode as Text);
                }
            }
        }
    }
}
