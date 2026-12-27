import { InvoicePage } from "../../_sections/InvoicePages";

export const metadata = { title: "Bills · Finance" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <InvoicePage side="payable" id={(await params).id} />;
}
