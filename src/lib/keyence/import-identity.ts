/** BT-600の1行を識別する。品番では識別しない。 */

export type HandheldApplyIdentity = {
  fileHash: string;
  lineKey: string;
};

/** ファイル内の行。同じファイルの再送でも行番号が同じなら同じ行 */
export function handheldFileLineKey(lineNumber: number): string {
  return `L${lineNumber}`;
}

/** 手入力・カメラの1件。行IDをファイル識別子にし、品番は使わない */
export function manualApplyIdentity(rowId: string): HandheldApplyIdentity {
  return { fileHash: rowId, lineKey: "manual" };
}

export function sameHandheldApply(left: HandheldApplyIdentity, right: HandheldApplyIdentity): boolean {
  return left.fileHash === right.fileHash && left.lineKey === right.lineKey;
}

/**
 * 同じファイルの同時実行は、この識別子が同じときだけ直列化する。
 * 別ファイルは別の取引なので、品番が同じでもここでは重ならない。
 */
export function sharesHandheldFileLock(left: HandheldApplyIdentity, right: HandheldApplyIdentity): boolean {
  return left.fileHash !== "" && left.fileHash === right.fileHash;
}
