import nodeFetch from "node-fetch";

export async function fetch(url, method, body): Promise<any> {
  return nodeFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
