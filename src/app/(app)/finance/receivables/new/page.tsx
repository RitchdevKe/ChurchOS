import { NewInvoicePage } from "../../_sections/InvoicePages";

export const metadata = { title: "New · Invoices" };

export default async function Page({ searchParams }: { searchParams: Promise<{ fe?: string; party?: string; request?: string }> }) {
  return <NewInvoicePage side="receivable" {...await searchParams} />;
}
