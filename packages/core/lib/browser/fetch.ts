export async function fetch(
  url: string,
  method: string,
  body: Record<string, string>
): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr: XMLHttpRequest = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response);
      } else {
        reject(new Error("Request failed with status " + xhr.status));
      }
    };
    xhr.onerror = () => {
      reject(new Error("Network error occurred"));
    };
    xhr.send(JSON.stringify(body));
  });
}
