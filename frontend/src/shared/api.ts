/** Sunucu 403 LICENSE_INVALID döndüğünde LicenseGate'e haber verilir */
export const LICENSE_INVALID_EVENT = "license:invalid";

export async function request<T>(
  path: string,
  token: string | null,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...options, headers });
  const renewed = res.headers.get("x-renew-token");
  if (renewed) {
    localStorage.setItem("gtk_token", renewed);
    window.dispatchEvent(new CustomEvent("gtk-token", { detail: renewed }));
  }
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) {
    localStorage.removeItem("gtk_token");
    window.dispatchEvent(new CustomEvent("gtk-token", { detail: null }));
  }
  if (res.status === 403 && json.code === "LICENSE_INVALID") {
    window.dispatchEvent(new CustomEvent(LICENSE_INVALID_EVENT, { detail: json.details ?? null }));
  }
  if (!res.ok) throw new Error(json.message || "İstek başarısız");
  return json.data ?? json;
}
