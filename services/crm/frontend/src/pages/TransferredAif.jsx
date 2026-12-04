import React from 'react';
import { ArrowRightLeft } from 'lucide-react';
import ClosedLeadsList from '../components/ClosedLeadsList';

// Leads handed over to the AIF team (Transfer to AIF): the AIF team was e-mailed each one with its
// history. They stay here with that history and can be revived if the lead comes back to the baskets.
export default function TransferredAif() {
    return (
        <ClosedLeadsList status="Transferred to AIF" title="Transferred to AIF" Icon={ArrowRightLeft}
            intro="Leads handed over to the AIF team. The AIF team was e-mailed each lead with its history; revive one if it comes back to the equity baskets."
            emptyTitle="No leads transferred to AIF" emptyText="Use Transfer to AIF on a lead (on Leads, or inside the lead) when it suits the AIF team better."
            dateLabel="Transferred" noteLabel="Why / last note"
            reviveHint="Why now? (optional) e.g. the AIF team sent the client back for an equity basket" />
    );
}
