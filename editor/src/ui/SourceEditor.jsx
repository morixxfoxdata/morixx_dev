import { useEffect, useRef } from 'preact/hooks';
import { basicSetup, EditorView } from 'codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { createBodyState, bodyText } from '../body-state.js';

// 本文の編集欄。docKey が変わったとき（復元や再読み込み）だけ作り直す
export function SourceEditor({ docKey, body, onChange, onFiles, viewRef }) {
  const host = useRef();
  const handlers = useRef();
  handlers.current = { onChange, onFiles };
  useEffect(() => {
    const files = (list) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    const view = new EditorView({
      parent: host.current,
      state: createBodyState(body, [
        basicSetup,
        markdown(),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => { if (u.docChanged) handlers.current.onChange(bodyText(u.state)); }),
        EditorView.domEventHandlers({
          paste: (e) => { const f = files(e.clipboardData?.files); if (!f.length) return false; e.preventDefault(); handlers.current.onFiles(f); return true; },
          drop: (e, v) => {
            const f = files(e.dataTransfer?.files);
            if (!f.length) return false;
            e.preventDefault();
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos != null) v.dispatch({ selection: { anchor: pos } });
            handlers.current.onFiles(f);
            return true;
          },
        }),
      ]),
    });
    viewRef.current = view;
    return () => view.destroy();
  }, [docKey]);
  return <div class="source" ref={host} />;
}

// カーソル位置に独立した段落として挿入する。改行は文書の改行コードに合わせる
export function insertBlock(view, text) {
  const { state } = view;
  const nl = state.lineBreak;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const before = from === line.from ? (line.number > 1 && state.doc.line(line.number - 1).length > 0 ? nl : '') : nl + nl;
  const insert = `${before}${text.replaceAll('\n', nl)}${nl}${nl}`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
  view.focus();
}
