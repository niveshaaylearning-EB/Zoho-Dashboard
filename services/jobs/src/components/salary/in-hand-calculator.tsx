"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { estimateMonthlyInHand, formatINR, monthlyGross } from "@/lib/parse/salary";

export function InHandCalculator({ initialLpa = 12 }: { initialLpa?: number }) {
  const [lpa, setLpa] = useState(String(initialLpa));
  const v = Number(lpa);
  const valid = isFinite(v) && v > 0 && v < 1000;
  const est = valid ? estimateMonthlyInHand(v) : null;
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="calc-lpa" className="text-xs text-muted-foreground">
          Annual CTC (₹ LPA)
        </Label>
        <Input id="calc-lpa" inputMode="decimal" value={lpa} onChange={(e) => setLpa(e.target.value)} className="w-32" />
      </div>
      {est && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Monthly gross (CTC ÷ 12)</dt>
          <dd className="text-right tabular">{formatINR(monthlyGross(v))}</dd>
          <dt className="text-muted-foreground">Estimated monthly in-hand</dt>
          <dd className="text-right font-medium tabular">{formatINR(est.monthly)}</dd>
          <dt className="text-muted-foreground">Estimated annual income tax</dt>
          <dd className="text-right tabular">{formatINR(est.annualTax)}</dd>
        </dl>
      )}
    </div>
  );
}
