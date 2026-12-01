import { TextSelection, type EditorState } from '@tiptap/pm/state';
import { nodeText } from './context';

/** Open an inline question beside the selection without replacing the source. */
export function beginThoughtTransaction(state: EditorState) {
  const { $from, $to, from, to, empty } = state.selection;
  const selected = empty
    ? ''
    : nodeText({
        type: 'doc',
        content: state.doc.slice(from, to).content.toJSON(),
      })
        .trim()
        .slice(0, 4000);
  const tr = state.tr;
  if (empty && $from.parent.type.name === 'paragraph') {
    if ($from.parent.textContent.startsWith('/'))
      return tr.setSelection(TextSelection.create(tr.doc, $from.end()));
    if (!$from.parent.content.size) {
      tr.insertText('/ ', from);
      return tr.setSelection(TextSelection.create(tr.doc, from + 2));
    }
  }
  // A selected list or block quote stays intact; place the question after its outer block.
  const position = $to.depth ? $to.after(1) : to;
  const paragraph = state.schema.nodes.paragraph.create(
    { companionSelection: selected },
    state.schema.text('/ '),
  );
  tr.insert(position, paragraph);
  return tr.setSelection(TextSelection.create(tr.doc, position + 3)).scrollIntoView();
}
