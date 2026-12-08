/**
 * Edge 83 / Chromium 83 向け PostCSS 互換変換（CommonJS: Next.js PostCSS ローダ互換）
 */

function dvhToVh(value) {
  return value.replace(/(\d*\.?\d+)dvh\b/g, "$1vh").replace(/\bdvh\b/g, "vh");
}

function expandInset(value) {
  const parts = value.trim().split(/\s+/);
  if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
  if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
  if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
  return [parts[0], parts[1], parts[2], parts[3] ?? parts[1]];
}

function halfGap(gapValue) {
  const m = String(gapValue)
    .trim()
    .match(/^(-?\d*\.?\d+)(px|rem|em|%)?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2] || "px";
  const half = n / 2;
  const text = Number.isInteger(half) ? String(half) : String(Math.round(half * 1000) / 1000);
  return `${text}${unit}`;
}

function edge83Compat() {
  return {
    postcssPlugin: "edge83-compat",
    OnceExit(root, { Declaration, Rule }) {
      root.walkDecls((decl) => {
        if (decl.prop === "inset") {
          const [top, right, bottom, left] = expandInset(decl.value);
          decl.replaceWith(
            new Declaration({ prop: "top", value: top }),
            new Declaration({ prop: "right", value: right }),
            new Declaration({ prop: "bottom", value: bottom }),
            new Declaration({ prop: "left", value: left })
          );
          return;
        }

        if (/\bdvh\b/.test(decl.value)) {
          const vhValue = dvhToVh(decl.value);
          if (vhValue !== decl.value) {
            decl.cloneBefore({ value: vhValue });
          }
        }
      });

      const gapFallbacks = [];

      root.walkRules((rule) => {
        const selector = rule.selector.trim();
        if (!/^\.gap(?:-[xy])?-/.test(selector)) return;

        let gapDecl;
        let rowGapDecl;
        let colGapDecl;

        rule.walkDecls((decl) => {
          if (decl.prop === "gap") gapDecl = decl;
          if (decl.prop === "row-gap") rowGapDecl = decl;
          if (decl.prop === "column-gap") colGapDecl = decl;
        });

        if (!gapDecl && !rowGapDecl && !colGapDecl) return;

        const parentHalf = gapDecl ? halfGap(gapDecl.value) : null;
        const rowHalf = rowGapDecl ? halfGap(rowGapDecl.value) : parentHalf;
        const colHalf = colGapDecl ? halfGap(colGapDecl.value) : parentHalf;

        if (gapDecl && parentHalf) {
          const parentRule = new Rule({ selector: `html.no-flex-gap ${selector}` });
          parentRule.append(new Declaration({ prop: "gap", value: "0" }));
          parentRule.append(new Declaration({ prop: "margin", value: `-${parentHalf}` }));
          const childRule = new Rule({ selector: `html.no-flex-gap ${selector} > *` });
          childRule.append(new Declaration({ prop: "margin", value: parentHalf }));
          gapFallbacks.push(parentRule, childRule);
          return;
        }

        if (rowGapDecl && rowHalf && !gapDecl) {
          const parentRule = new Rule({ selector: `html.no-flex-gap ${selector}` });
          parentRule.append(new Declaration({ prop: "row-gap", value: "0" }));
          parentRule.append(new Declaration({ prop: "margin-top", value: `-${rowHalf}` }));
          parentRule.append(new Declaration({ prop: "margin-bottom", value: `-${rowHalf}` }));
          const childRule = new Rule({ selector: `html.no-flex-gap ${selector} > *` });
          childRule.append(new Declaration({ prop: "margin-top", value: rowHalf }));
          childRule.append(new Declaration({ prop: "margin-bottom", value: rowHalf }));
          gapFallbacks.push(parentRule, childRule);
        }

        if (colGapDecl && colHalf && !gapDecl) {
          const parentRule = new Rule({ selector: `html.no-flex-gap ${selector}` });
          parentRule.append(new Declaration({ prop: "column-gap", value: "0" }));
          parentRule.append(new Declaration({ prop: "margin-left", value: `-${colHalf}` }));
          parentRule.append(new Declaration({ prop: "margin-right", value: `-${colHalf}` }));
          const childRule = new Rule({ selector: `html.no-flex-gap ${selector} > *` });
          childRule.append(new Declaration({ prop: "margin-left", value: colHalf }));
          childRule.append(new Declaration({ prop: "margin-right", value: colHalf }));
          gapFallbacks.push(parentRule, childRule);
        }
      });

      for (const rule of gapFallbacks) {
        root.append(rule);
      }
    },
  };
}

edge83Compat.postcss = true;
module.exports = edge83Compat;
