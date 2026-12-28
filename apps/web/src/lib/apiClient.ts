const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...options.headers },
  });

  const data = parseBody(response, await response.text());

  if (!response.ok) {
    throw new ApiError(response.status, data?.error ?? response.statusText, data?.details);
  }
  return data as T;
}

/**
 * The server answers in JSON. Anything else (a proxy's HTML error page while the app restarts or is
 * unreachable) becomes a plain message instead of "Unexpected token '<' … is not valid JSON".
 */
function parseBody(response: Response, text: string) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(
      response.status,
      response.ok
        ? "The server sent an unexpected answer. Refresh the page and try again."
        : `The server couldn't be reached just now (error ${response.status}). Wait a moment and try again.`,
    );
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PATCH", body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PUT", body: body ? JSON.stringify(body) : undefined }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  // FormData needs the browser to set its own multipart boundary in Content-Type — request()
  // always forces application/json, so this bypasses that instead of reusing it.
  postFormData: async <T>(path: string, formData: FormData): Promise<T> => {
    const response = await fetch(`${API_URL}${path}`, { method: "POST", credentials: "include", body: formData });
    const data = parseBody(response, await response.text());
    if (!response.ok) throw new ApiError(response.status, data?.error ?? response.statusText, data?.details);
    return data as T;
  },
  // For endpoints that return a binary file (e.g. an .xlsx export) rather than JSON — an error
  // response is still JSON, so that path is parsed normally for a real error message.
  postBlob: async (path: string, body: unknown): Promise<Blob> => {
    const response = await fetch(`${API_URL}${path}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new ApiError(response.status, data?.error ?? response.statusText, data?.details);
    }
    return response.blob();
  },
};
