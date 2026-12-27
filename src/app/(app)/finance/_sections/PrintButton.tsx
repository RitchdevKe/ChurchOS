"use client";

import { btnGhost } from "@/components/ui";

export const PrintButton = () => <button type="button" className={`${btnGhost} print:hidden`} onClick={() => window.print()}>Print or save as PDF</button>;
