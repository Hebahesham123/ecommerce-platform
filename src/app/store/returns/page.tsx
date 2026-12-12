import RequestForm from "./request-form";
import { localTitle } from "@/lib/store-locale";

export const generateMetadata = () => localTitle("Return an order", "إرجاع طلب");

// Reads the shopper's own orders through the session cookie.
export const dynamic = "force-dynamic";

export default function ReturnsPage() {
  return <RequestForm kind="return" />;
}
