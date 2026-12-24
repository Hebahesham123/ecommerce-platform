// bcryptjs 2.4 ships without type declarations.
//
// compare() is read by lib/admin-session (the environment owner's password)
// and lib/staff-auth (a member's); hash() is written by lib/staff-auth when
// the owner sets one. Nothing else in the package is used.
declare module "bcryptjs" {
  export function compare(data: string, encrypted: string): Promise<boolean>;
  export function hash(data: string, saltOrRounds: string | number): Promise<string>;
}
