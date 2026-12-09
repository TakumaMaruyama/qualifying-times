export function resultHref(query: string, embedded: boolean) {
  const params = new URLSearchParams(query);
  if (embedded) params.set("embed", "mns");
  const search = params.toString();
  return search ? `/result?${search}` : "/result";
}
