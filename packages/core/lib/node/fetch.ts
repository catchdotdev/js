import nodeFetch from "node-fetch";

export async function fetch(
  url: string,
  method: string,
  body: Record<string, string>
): Promise<any> {
  return nodeFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
