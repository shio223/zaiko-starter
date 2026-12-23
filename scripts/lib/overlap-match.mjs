export function compact(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\u3000/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function companyCore(value) {
  return compact(value).replace(/株式会社|有限会社|\(株\)|\(有\)|㈱|㈲/g, "");
}

export function similarCompany(a, b) {
  const left = companyCore(a);
  const right = companyCore(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export function similarEquip(a, b) {
  const left = compact(a).replace(/[^0-9a-z]/g, "");
  const right = compact(b).replace(/[^0-9a-z]/g, "");
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export function webKey(web) {
  if (web.machine_key) return `${web.kind}:${web.id}:${web.machine_key}`;
  return `${web.kind}:${web.id}:${web.equipment_name}:${web.inspection_type}`;
}

export function matchRows(excelRows, webUnits) {
  const usedWeb = new Set();
  const auto = [];
  const review = [];
  const excelOnly = [];
  for (const excel of excelRows) {
    const candidates = webUnits.filter((web) => web.work_date === excel.work_date && !usedWeb.has(webKey(web)));
    const scored = candidates
      .map((web) => {
        const company =
          similarCompany(excel.company_name, web.site_name) ||
          similarCompany(excel.company_name, web.customer_name);
        const equip = similarEquip(excel.equipment_name, web.equipment_name);
        return { web, company, equip, score: (company ? 2 : 0) + (equip ? 2 : 0) };
      })
      .filter((item) => item.score >= 2)
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best) {
      excelOnly.push(excel);
      continue;
    }
    usedWeb.add(webKey(best.web));
    const item = { excel, web: best.web };
    if (best.company && best.equip) auto.push(item);
    else review.push(item);
  }
  const webOnly = webUnits.filter((web) => !usedWeb.has(webKey(web)));
  return { auto, review, excelOnly, webOnly };
}

export function tokyoDate(stamp) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(stamp));
}

export function companyNameOf(siteName, customerName) {
  const site = String(siteName ?? "").trim();
  if (site) return site;
  return String(customerName ?? "").trim();
}
