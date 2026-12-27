import { InvoicePage } from "../../_sections/InvoicePages";

export const metadata = { title: "Invoices · Finance" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <InvoicePage side="receivable" id={(await params).id} />;
}
