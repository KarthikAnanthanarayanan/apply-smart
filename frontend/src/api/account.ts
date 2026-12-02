import { request } from "./client";

export function deleteAccount(token: string) {
  return request<void>("/account", { method: "DELETE", token });
}
