/**
 * The only Zoho mailing lists this app is authorized to pull contacts from for
 * testing/audience-building. STRICT: never add another list here without the user
 * explicitly naming it — everything else in the account is a real client list.
 */
export const ALLOWED_AUDIENCE_LISTS = [
  { key: "3z82c42820ee59b17a19f9cad99f6f23eb0ab482492c39aac534cd6a05102ce859", name: "Jay" },
  { key: "3z16db9f45f7ae06b0a826d301bf2b7b6d853f1d3ae87fdaa2ae475f6f4265f216", name: "Jay Pari Test" },
] as const;

export function isAllowedAudienceListKey(key: string): boolean {
  return ALLOWED_AUDIENCE_LISTS.some((l) => l.key === key);
}
