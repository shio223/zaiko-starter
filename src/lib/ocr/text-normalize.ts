/**
 * 文字認識の結果を、日本語の表記にそろえる。
 * PaddleOCR の辞書は簡体字を含むため、日本語で使わない簡体字を日本語の字に直す。
 */

/** 日本語では使わない簡体字 → 日本語の字（認識モデルが近い字形に出しやすいもの） */
const SIMPLIFIED_TO_JAPANESE: Record<string, string> = {
  场: "場", 净: "浄", 业: "業", 术: "術", 检: "検", 车: "車", 钢: "鋼", 机: "機",
  东: "東", 门: "門", 开: "開", 间: "間", 关: "関", 电: "電", 动: "動", 压: "圧",
  缩: "縮", 种: "種", 长: "長", 阳: "陽", 气: "気", 铁: "鉄", 铜: "銅", 洁: "潔",
  过: "過", 县: "県", 济: "済", 荣: "栄", 务: "務", 产: "産", 发: "発", 后: "後",
  头: "頭", 师: "師", 经: "経", 设: "設", 备: "備", 总: "総", 线: "線", 输: "輸",
  运: "運", 维: "維", 护: "護", 试: "試", 验: "験", 损: "損", 换: "換", 测: "測",
  仪: "儀", 读: "読", 须: "須", 红: "紅", 蓝: "藍", 处: "処", 对: "対", 应: "応",
  战: "戦", 团: "団", 园: "園", 环: "環", 图: "図", 圆: "円", 岛: "島", 归: "帰",
  临: "臨", 报: "報", 执: "執", 权: "権", 类: "類", 离: "離", 节: "節", 兴: "興",
  亚: "亜", 龙: "竜", 馆: "館", 厅: "庁", 价: "価",
};

/** NFKC で壊したくない文字（ローマ数字・㈱ など） */
const PROTECTED = /[\u2160-\u216B\u2170-\u217B\u3231\u3232\u3239]/;

/**
 * 画面に出す文字へ整える：
 * 簡体字→日本語の字、半角カナ→全角、全角英数→半角、中点をそろえる。
 * ローマ数字（Ⅱ・Ⅲ）や ㈱ は変えない。
 */
export function toDisplayText(input: string): string {
  let out = "";
  for (const ch of Array.from(input)) {
    if (PROTECTED.test(ch)) {
      out += ch;
      continue;
    }
    const mapped = SIMPLIFIED_TO_JAPANESE[ch] ?? ch;
    // 半角カナ・全角英数・全角記号など（NFKC で素直に直るもの）だけ変換する
    const code = mapped.codePointAt(0) ?? 0;
    const needsNfkc =
      (code >= 0xff01 && code <= 0xff5e) || (code >= 0xff61 && code <= 0xff9f) || code === 0x3000;
    out += needsNfkc ? mapped.normalize("NFKC") : mapped;
  }
  return out
    .replace(/[·･•]/g, "・")
    .replace(/\u3000/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .normalize("NFC");
}

/** 手書きで取り違えやすい、カタカナと漢字の似た字（比較のときだけ同じ字として扱う） */
const LOOK_ALIKE: Record<string, string> = {
  力: "カ", 口: "ロ", 二: "ニ", 八: "ハ", 工: "エ", 夕: "タ", 卜: "ト", 三: "ミ",
};

/** 濁点・半濁点・小さい字を外し、似た字をそろえる（手書きカナの読み間違い対策） */
function foldKana(input: string): string {
  return Array.from(input.normalize("NFD").replace(/[\u3099\u309A]/g, ""))
    .map((ch) => LOOK_ALIKE[ch] ?? ch)
    .join("")
    .replace(/[ァィゥェォッャュョ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 1));
}

/** 比較用のキー：表記ゆれ（㈱/株式会社/(株)、全角半角、中点、ハイフン、空白、大文字小文字）を無くす */
export function normalizeKey(input: string): string {
  const base = toDisplayText(input)
    .replace(/株式会社|\(株\)|（株）|㈱/g, "株")
    .replace(/有限会社|\(有\)|（有）|㈲/g, "有")
    .normalize("NFKC")
    .replace(/[\s・.,，、。\-‐‑‒–—―−ー_/／()（）\[\]]/g, "")
    .toUpperCase();
  return foldKana(base);
}

/** 型番の比較用キー：英大文字・数字・ローマ数字の並びにそろえる */
export function normalizeModelKey(input: string): string {
  return toDisplayText(input)
    .normalize("NFKC")
    .replace(/[\s\-‐‑‒–—―−ー_]/g, "")
    .toUpperCase();
}
