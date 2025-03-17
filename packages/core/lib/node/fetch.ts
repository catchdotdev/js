async function fetchInThisFile(
  url: string,
  method: string,
  body: Record<string, string>,
): Promise<any> {
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export { fetchInThisFile as fetch };
