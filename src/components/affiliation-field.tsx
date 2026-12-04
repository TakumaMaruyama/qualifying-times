import { PREFECTURES } from "@/lib/affiliation";

export function AffiliationField({ value, onChange }: {
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  return (
    <label className="block space-y-1 text-sm font-medium">
      <span>所属都道府県</span>
      <select className="block min-h-11 w-full rounded border border-zinc-300 bg-white px-3"
        value={value ?? ""} onChange={(event) => onChange(event.currentTarget.value || null)}>
        <option value="">未選択</option>
        {PREFECTURES.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>
  );
}
