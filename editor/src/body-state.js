// 本文欄（CodeMirror）の状態。改行コードを変えずに出し入れする
import { EditorState } from '@codemirror/state';

// 本文が CRLF で統一されていれば CRLF を区切りにし、それ以外は \n だけを区切りにして \r を文字として残す
const lineSeparatorFor = (body) => (body.includes('\r\n') && !/(^|[^\r])\n/.test(body) ? '\r\n' : '\n');

export const createBodyState = (body, extensions = []) => EditorState.create({ doc: body, extensions: [EditorState.lineSeparator.of(lineSeparatorFor(body)), ...extensions] });

// doc.toString() は常に \n で連結するので、区切りを保つ sliceDoc を使う
export const bodyText = (state) => state.sliceDoc();
