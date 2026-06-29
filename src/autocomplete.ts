import { App } from 'obsidian';

/**
 * Tag autocomplete dropdown component.
 * Attaches to a search input and shows matching tags from the vault
 * when the user types a `#` prefix.
 */
export class TagAutocomplete {
    private app: App;
    private inputEl: HTMLInputElement;
    private dropdownEl: HTMLDivElement;
    private items: string[] = [];
    private selectedIndex: number = -1;

    constructor(app: App, inputEl: HTMLInputElement, container: HTMLElement) {
        this.app = app;
        this.inputEl = inputEl;

        // Dropdown is positioned relative to the container (ts-search-wrapper)
        this.dropdownEl = container.createDiv({ cls: 'ts-autocomplete-dropdown' });
        this.dropdownEl.style.display = 'none';

        this.bindEvents();
    }

    private bindEvents() {
        this.inputEl.addEventListener('input', () => this.onInput());
        this.inputEl.addEventListener('keydown', (e) => this.onKeydown(e));
        // Delay blur so mousedown on dropdown item fires first
        this.inputEl.addEventListener('blur', () => {
            setTimeout(() => this.hide(), 150);
        });
    }

    /**
     * Detect the `#fragment` the cursor is currently inside.
     * Returns null if cursor is not inside a `#word` token.
     */
    private getCurrentFragment(): { fragment: string; fragmentStart: number } | null {
        const value = this.inputEl.value;
        const cursorPos = this.inputEl.selectionStart ?? value.length;
        const textBeforeCursor = value.substring(0, cursorPos);

        // Find the last `#` before the cursor that has no space between it and the cursor
        const lastHashIndex = textBeforeCursor.lastIndexOf('#');
        if (lastHashIndex === -1) return null;

        const fragment = textBeforeCursor.substring(lastHashIndex);
        // If there's any whitespace in fragment, cursor is past this token
        if (/\s/.test(fragment)) return null;

        return { fragment, fragmentStart: lastHashIndex };
    }

    private onInput() {
        const frag = this.getCurrentFragment();

        if (!frag) {
            this.hide();
            return;
        }

        // fragment is "#" or "#foo" → strip leading # to get search term
        const searchTerm = frag.fragment.substring(1).toLowerCase();
        this.showSuggestions(searchTerm);
    }

    private showSuggestions(searchTerm: string) {
        // getTags() exists at runtime but may not be in older type definitions
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const allTags: Record<string, number> = (this.app.metadataCache as any).getTags() || {};

        // Fuzzy subsequence match: all query chars must appear in order in the tag.
        // Consecutive runs get bonus score; shorter tags win ties.
        const fuzzyScore = (tag: string, query: string): number | null => {
            if (query.length === 0) return 0;
            const s = tag.toLowerCase();
            const q = query.toLowerCase();
            let qi = 0;
            let score = 0;
            let consecutive = 0;
            for (let si = 0; si < s.length && qi < q.length; si++) {
                if (s[si] === q[qi]) {
                    qi++;
                    consecutive++;
                    score += 1 + consecutive * 2; // consecutive bonus
                } else {
                    consecutive = 0;
                }
            }
            if (qi < q.length) return null; // not all chars matched
            return score - tag.length * 0.1; // shorter tag = slightly higher score
        };

        const matching: [string, number][] = Object.entries(allTags)
            .map(([tag, count]): [string, number, number] | null => {
                const ms = fuzzyScore(tag, searchTerm);
                if (ms === null) return null;
                return [tag, count as number, ms];
            })
            .filter((x): x is [string, number, number] => x !== null)
            .sort((a, b) => b[2] - a[2] || b[1] - a[1]) // match quality first, then frequency
            .map(([tag, count]): [string, number] => [tag, count])
            .slice(0, 20);

        if (matching.length === 0) {
            this.hide();
            return;
        }

        this.items = matching.map(([tag]) => tag);
        this.selectedIndex = -1;
        this.renderDropdown(matching);
        this.dropdownEl.style.display = 'block';
    }

    private renderDropdown(items: [string, number][]) {
        this.dropdownEl.empty();

        items.forEach(([tag, count], index) => {
            const item = this.dropdownEl.createDiv({ cls: 'ts-autocomplete-item' });
            item.createSpan({ cls: 'ts-autocomplete-tag', text: tag });
            item.createSpan({ cls: 'ts-autocomplete-count', text: `×${count}` });

            item.addEventListener('mousedown', (e) => {
                e.preventDefault(); // prevent input blur
                this.selectItem(index);
            });
        });
    }

    private updateSelection() {
        const items = this.dropdownEl.querySelectorAll('.ts-autocomplete-item');
        items.forEach((item, i) => {
            (item as HTMLElement).toggleClass('is-selected', i === this.selectedIndex);
        });
        if (this.selectedIndex >= 0 && items[this.selectedIndex]) {
            (items[this.selectedIndex] as HTMLElement).scrollIntoView({ block: 'nearest' });
        }
    }

    private onKeydown(e: KeyboardEvent) {
        if (this.dropdownEl.style.display === 'none') return;

        switch (e.key) {
            case 'ArrowDown':
                e.preventDefault();
                this.selectedIndex = Math.min(this.selectedIndex + 1, this.items.length - 1);
                this.updateSelection();
                break;
            case 'ArrowUp':
                e.preventDefault();
                this.selectedIndex = Math.max(this.selectedIndex - 1, -1);
                this.updateSelection();
                break;
            case 'Enter':
                if (this.selectedIndex >= 0) {
                    e.preventDefault();
                    e.stopPropagation(); // prevent triggering search
                    this.selectItem(this.selectedIndex);
                }
                break;
            case 'Escape':
                this.hide();
                break;
        }
    }

    private selectItem(index: number) {
        const tag = this.items[index];
        if (!tag) return;

        const frag = this.getCurrentFragment();
        if (!frag) return;

        const value = this.inputEl.value;
        const cursorPos = this.inputEl.selectionStart ?? value.length;
        const before = value.substring(0, frag.fragmentStart);
        const after = value.substring(cursorPos);

        // Replace the in-progress #fragment with the chosen tag, add trailing space
        const newValue = before + tag + (after.startsWith(' ') ? '' : ' ') + after.trimStart();
        this.inputEl.value = newValue;

        // Place cursor right after the inserted tag + space
        const newPos = before.length + tag.length + 1;
        this.inputEl.setSelectionRange(newPos, newPos);
        this.inputEl.focus();

        this.hide();
    }

    hide() {
        this.dropdownEl.style.display = 'none';
        this.selectedIndex = -1;
    }

    destroy() {
        this.dropdownEl.remove();
    }
}
