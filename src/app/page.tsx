import { redirect } from "next/navigation";

// The site's own address is the shop. Staff reach the dashboard at /dashboard
// (or the shared sign-in page); a shopper typing the address must never meet
// the dashboard's login.
export default function Home() {
  redirect("/shop");
}
