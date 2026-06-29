import { Editor, MarkdownView, Menu, Plugin } from 'obsidian';
import { TagSearchView, VIEW_TYPE_TAG_SEARCH } from './view';
import { TagSearchSettings, DEFAULT_SETTINGS } from './types';
import { TagSearchSettingTab } from './settings';
import { flashField } from './flash';

export default class TagSearchPlugin extends Plugin {
    settings: TagSearchSettings;

    async onload() {
        console.log('Tag Search Pro: Loading...');
        await this.loadSettings();

        this.addSettingTab(new TagSearchSettingTab(this.app, this));

        // Transient yellow highlight shown when jumping to a search result.
        this.registerEditorExtension(flashField);

        this.registerView(
            VIEW_TYPE_TAG_SEARCH,
            (leaf) => new TagSearchView(leaf, this)
        );

        // ── Command 1: Open Tag Search window ──────────────────────────────
        // Three-level fallback for query:
        //   1. Selected text  →  2. Tag at cursor  →  3. Empty (just focus input)
        this.addCommand({
            id: 'tag-search-open-window',
            name: 'Open Tag Search window',
            callback: () => {
                const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
                let query = '';

                if (activeView) {
                    const editor = activeView.editor;
                    const selection = editor.getSelection().trim();
                    if (selection.length > 0) {
                        query = selection;
                    } else {
                        query = this.getTagAtCursor(editor) || '';
                    }
                }

                this.openSearchWindow(query, 'window');
            },
        });

        // ── Command 2: Search selected text ────────────────────────────────
        // Only active when text is selected in the editor.
        this.addCommand({
            id: 'tag-search-selected',
            name: 'Search selected text in Tag Search',
            editorCheckCallback: (checking: boolean, editor: Editor) => {
                const selection = editor.getSelection().trim();
                if (!selection) return false;
                if (!checking) {
                    this.openSearchWindow(selection, 'window');
                }
                return true;
            },
        });

        // ── Right-click context menu ────────────────────────────────────────
        this.registerEvent(
            this.app.workspace.on('editor-menu', (menu: Menu, editor: Editor, view: MarkdownView) => {
                const tag = this.getTagAtCursor(editor);

                if (tag) {
                    menu.addItem((item) =>
                        item.setTitle(`🔍 Search ${tag} (Tab)`)
                            .setIcon('search')
                            .setSection('action')
                            .onClick(() => this.openSearchWindow(tag, 'tab'))
                    );
                    menu.addItem((item) =>
                        item.setTitle(`Popout Search ${tag} (Window)`)
                            .setIcon('popup-open')
                            .setSection('action')
                            .onClick(() => this.openSearchWindow(tag, 'window'))
                    );
                    return;
                }

                const selection = editor.getSelection().trim();
                if (selection.length > 0) {
                    const displayText = selection.length > 15
                        ? selection.substring(0, 15) + '…'
                        : selection;
                    menu.addItem((item) =>
                        item.setTitle(`🔍 Search "${displayText}" (Tab)`)
                            .setIcon('search')
                            .setSection('action')
                            .onClick(() => this.openSearchWindow(selection, 'tab'))
                    );
                    menu.addItem((item) =>
                        item.setTitle(`Popout "${displayText}" (Window)`)
                            .setIcon('popup-open')
                            .setSection('action')
                            .onClick(() => this.openSearchWindow(selection, 'window'))
                    );
                }
            })
        );
    }

    async openSearchWindow(query: string, type: 'tab' | 'window') {
        const { workspace } = this.app;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const leaf = workspace.getLeaf(type as any);
        await leaf.setViewState({ type: VIEW_TYPE_TAG_SEARCH, active: true });

        // Resize & reposition the popout window
        if (type === 'window' && leaf.view?.containerEl) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const win = (leaf.view.containerEl.ownerDocument as any).defaultView;
            if (win) {
                // ── Restore position first ────────────────────────────────────
                // Move the window to the correct monitor BEFORE resizing, so the
                // OS doesn't clamp the size based on the primary monitor's bounds.
                const { popoutX, popoutY } = this.settings;
                if (popoutX !== undefined && popoutY !== undefined) {
                    // 1st move: Sends the window into the ballpark of the target monitor.
                    win.moveTo(popoutX, popoutY);
                    
                    // Chromium Bug Fix: "Wandering Window" on Mixed-DPI Monitors
                    // If the target monitor has a different DPI (e.g. 125%) than the primary (100%),
                    // the first moveTo is interpreted in the primary's coordinate space. 
                    // This causes the window to fall short. Over multiple opens, it "walks" 
                    // to the edge of the monitor. 
                    // By moving it a 2nd time after it lands on the new monitor, Chromium uses 
                    // the correct DPI context to set the flawless logical position.
                    setTimeout(() => {
                        win.moveTo(popoutX, popoutY);
                        
                        // ── Restore size (Delayed to ensure correct DPI context) ──
                        const logW = Math.max(400, this.settings.popoutWidth);
                        const logH = Math.max(300, this.settings.popoutHeight);
                        win.resizeTo(logW, logH);     
                    }, 50);
                } else {
                    const centerX = Math.round((win.screen.availWidth  - 400) / 2);
                    const centerY = Math.round((win.screen.availHeight - 300) / 2);
                    win.moveTo(centerX, centerY);
                    const logW = Math.max(400, this.settings.popoutWidth);
                    const logH = Math.max(300, this.settings.popoutHeight);
                    win.resizeTo(logW, logH);
                }

                // ── Reliable persistence while the window is alive ────────────
                const saveSize = () => {
                    this.settings.popoutWidth  = win.outerWidth;
                    this.settings.popoutHeight = win.outerHeight;
                    // Reset the physicalPixels flag so we know it's back to logical
                    this.settings.physicalPixels = false;
                    this.saveSettings();
                };

                const savePos = () => {
                    this.settings.popoutX = win.screenX;
                    this.settings.popoutY = win.screenY;
                    this.saveSettings();
                };

                // 1. Size: debounced resize event
                let resizeTimer: ReturnType<typeof setTimeout> | null = null;
                const onResize = () => {
                    if (resizeTimer) clearTimeout(resizeTimer);
                    resizeTimer = setTimeout(saveSize, 600);
                };
                win.addEventListener('resize', onResize);

                // 2. Position: poll every 1.5 s (no 'move' event in browsers)
                let lastX = win.screenX;
                let lastY = win.screenY;
                const positionInterval = win.setInterval(() => {
                    const x = win.screenX;
                    const y = win.screenY;
                    if (x !== lastX || y !== lastY) {
                        lastX = x;
                        lastY = y;
                        savePos();
                    }
                }, 1500);

                // 3. beforeunload: final snapshot + cleanup
                win.addEventListener('beforeunload', () => {
                    if (resizeTimer) clearTimeout(resizeTimer);
                    win.clearInterval(positionInterval);
                    win.removeEventListener('resize', onResize);
                    saveSize();
                    savePos();
                });
            }
        }

        // Fill query and trigger search (or just focus if empty)
        setTimeout(() => {
            if (leaf.view instanceof TagSearchView) {
                if (query) {
                    leaf.view.searchFromOutside(query);
                } else {
                    leaf.view.focusInput();
                }
            }
        }, 100);
    }

    /** Extract the tag word (`#foo`) under the cursor, or null. */
    getTagAtCursor(editor: Editor): string | null {
        const cursor = editor.getCursor();
        const lineText = editor.getLine(cursor.line);
        const ch = cursor.ch;

        let start = ch;
        while (start > 0 && !/\s/.test(lineText.charAt(start - 1))) start--;
        let end = ch;
        while (end < lineText.length && !/\s/.test(lineText.charAt(end))) end++;

        const word = lineText.slice(start, end);
        return /^#[^\s]+$/.test(word) ? word : null;
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    onunload() {}
}
