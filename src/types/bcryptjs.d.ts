// bcryptjs 2.4 ships without type declarations; only compare() is used (lib/admin-session).
declare module "bcryptjs" {
  export function compare(data: string, encrypted: string): Promise<boolean>;
}
