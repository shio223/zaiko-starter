import type { ScheduleMember } from "@/lib/types/schedule";

export const CALENDAR_SEARCH_PAGE_SIZE = 40;
export const CALENDAR_SEARCH_MAX_PAGE_SIZE = 80;

export type CalendarSearchHit = {
  key: string;
  open_id: string;
  work_date: string;
  company_name: string;
  facility_name: string;
  equipment_name: string;
  machine_number: string;
  work_content: string;
  workers: string;
  case_owner: string;
  source: "live" | "excel";
};

export function compactSearchText(value: string): string {
  return value.replace(/\u3000/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

export function companyNameOfSchedule(siteName: string, customerName: string): string {
  const site = siteName.trim();
  if (site) return site;
  return customerName.trim();
}

export function matchesCompanyQuery(
  query: string,
  fields: Array<string | null | undefined>
): boolean {
  const needle = compactSearchText(query);
  if (!needle) return true;
  return fields.some((field) => compactSearchText(String(field ?? "")).includes(needle));
}

export function namesOfMembers(members: ScheduleMember[], ids: string[]): string {
  const names = ids
    .map((id) => members.find((member) => member.id === id)?.name.trim() ?? "")
    .filter(Boolean);
  return names.join("・");
}

export function workersMatchMember(workers: string, memberName: string): boolean {
  const needle = compactSearchText(memberName);
  if (!needle) return false;
  const hay = compactSearchText(workers);
  if (!hay) return false;
  if (hay === needle) return true;
  return hay.split(/[・,、\/]/).some((part) => compactSearchText(part) === needle);
}

export function unitWorkerIds(
  unitMemberIds: string[] | null | undefined,
  scheduleMemberIds: string[]
): string[] {
  const unitIds = Array.isArray(unitMemberIds) ? unitMemberIds.filter(Boolean) : [];
  if (unitIds.length > 0) return unitIds;
  return scheduleMemberIds.filter(Boolean);
}

export function liveUnitMatchesMember(args: {
  memberId: string;
  memberName: string;
  caseOwner: string | null | undefined;
  unitMemberIds: string[] | null | undefined;
  scheduleMemberIds: string[];
}): boolean {
  if (args.memberId && unitWorkerIds(args.unitMemberIds, args.scheduleMemberIds).includes(args.memberId)) {
    return true;
  }
  const owner = String(args.caseOwner ?? "").trim();
  return Boolean(owner) && compactSearchText(owner) === compactSearchText(args.memberName);
}

export function parseSearchPage(value: string | null): number {
  const page = Number(value ?? "1");
  if (!Number.isInteger(page) || page < 1) return 1;
  return page;
}

export function parseSearchPageSize(value: string | null): number {
  const size = Number(value ?? String(CALENDAR_SEARCH_PAGE_SIZE));
  if (!Number.isInteger(size) || size < 1) return CALENDAR_SEARCH_PAGE_SIZE;
  return Math.min(size, CALENDAR_SEARCH_MAX_PAGE_SIZE);
}
