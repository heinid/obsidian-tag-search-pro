import { StateEffect, StateField, Range } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';

// A transient yellow highlight used to point out where a search result lives
// after jumping to it. It is a CM6 decoration (not a DOM hack), so it survives
// the editor's own re-rendering and clears itself after a short delay.

export const setFlashEffect = StateEffect.define<{ from: number; to: number } | null>();

const flashMark = Decoration.mark({ class: 'ts-jump-flash' });

export const flashField = StateField.define<DecorationSet>({
    create() {
        return Decoration.none;
    },
    update(value, tr) {
        value = value.map(tr.changes);
        for (const effect of tr.effects) {
            if (effect.is(setFlashEffect)) {
                const v = effect.value;
                if (!v) return Decoration.none;
                const from = Math.max(0, Math.min(v.from, tr.state.doc.length));
                const to = Math.max(from, Math.min(v.to, tr.state.doc.length));
                if (to <= from) return Decoration.none;
                // A mark decoration only paints the actual text glyphs (wrapping
                // line by line), so trailing line whitespace stays un-highlighted.
                const ranges: Range<Decoration>[] = [flashMark.range(from, to)];
                return Decoration.set(ranges, true);
            }
        }
        return value;
    },
    provide: (f) => EditorView.decorations.from(f),
});

let flashTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

// Briefly highlight [from, to) in the given editor, then fade it out.
export function flashRange(view: EditorView, from: number, to: number, durationMs = 1600): void {
    view.dispatch({ effects: setFlashEffect.of({ from, to }) });
    const prev = flashTimers.get(view);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
        view.dispatch({ effects: setFlashEffect.of(null) });
        flashTimers.delete(view);
    }, durationMs);
    flashTimers.set(view, timer);
}
