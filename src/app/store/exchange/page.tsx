import RequestForm from "../returns/request-form";
import { localTitle } from "@/lib/store-locale";

export const generateMetadata = () => localTitle("Exchange an item", "استبدال منتج");

// Reads the shopper's own orders through the session cookie.
export const dynamic = "force-dynamic";

export default function ExchangePage() {
  return <RequestForm kind="exchange" />;
}
