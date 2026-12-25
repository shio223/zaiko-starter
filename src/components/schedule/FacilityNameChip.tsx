/** チケット上の設備名と機械型式。同じグレー背景で、設備名があるときは上下2段にする。 */
export function EquipmentIdentityChip({
  facilityName,
  equipmentName,
  sizeClass,
}: {
  facilityName?: string | null;
  equipmentName?: string | null;
  sizeClass: string;
}) {
  const facility = (facilityName ?? "").trim();
  const name = (equipmentName ?? "").trim();
  if (!facility && !name) return null;
  if (!facility) {
    return (
      <span
        className={`inline-block max-w-full truncate rounded bg-gray-100 px-1 py-px text-left align-middle font-normal leading-[1.25] text-gray-700 ${sizeClass}`}
      >
        {name}
      </span>
    );
  }
  const fullText = [facility, name].filter(Boolean).join(" / ");
  return (
    <span
      className={`block w-full min-w-0 max-w-full rounded bg-gray-100 px-1 py-px text-left align-middle font-normal ${sizeClass}`}
      title={fullText}
    >
      <span
        className="block truncate leading-[1.2]"
        style={{ color: "#15803D" }}
      >
        {facility}
      </span>
      {name ? (
        <span className="block truncate leading-[1.2] text-gray-700">
          {name}
        </span>
      ) : null}
    </span>
  );
}
