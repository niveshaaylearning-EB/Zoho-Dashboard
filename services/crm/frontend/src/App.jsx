import React, { Suspense, lazy, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/ui/toast';
import Layout from './components/Layout';
import Prospects from './pages/Prospects';

// Leads is the landing page, so it is in the first file. Every other page is a file of its own, loaded
// in the background as soon as the browser is idle: the first screen comes up fast, and moving between
// tabs afterwards is instant (the page is already there).
const PAGES = {
    meetings: () => import('./pages/Meetings'),
    analytics: () => import('./pages/Analytics'),
    notInterested: () => import('./pages/NotInterested'),
    confirmed: () => import('./pages/Confirmed'),
    transferredAif: () => import('./pages/TransferredAif'),
    fromAif: () => import('./pages/FromAif'),
    websiteLeads: () => import('./pages/WebsiteLeads'),
};
const Meetings = lazy(PAGES.meetings);
const Analytics = lazy(PAGES.analytics);
const NotInterested = lazy(PAGES.notInterested);
const Confirmed = lazy(PAGES.confirmed);
const TransferredAif = lazy(PAGES.transferredAif);
const FromAif = lazy(PAGES.fromAif);
const WebsiteLeads = lazy(PAGES.websiteLeads);

const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 3000 }) : window.setTimeout(fn, 1200));

function PageLoading() {
    return (
        <div className="space-y-4" aria-busy="true">
            <div className="h-8 w-48 animate-pulse rounded bg-muted" />
            <div className="h-[60vh] animate-pulse rounded-2xl bg-muted" />
        </div>
    );
}

// Sign-in is the Niveshaay dashboard's: by the time this renders, the dashboard has checked the
// login and the CRM section (main.jsx loaded who it is).

export default function App() {
    useEffect(() => {
        // One page at a time, each when the browser has nothing else to do.
        const queue = Object.values(PAGES);
        let cancelled = false;
        const next = () => {
            const load = queue.shift();
            if (!load || cancelled) return;
            load().catch(() => {}).finally(() => idle(next));
        };
        idle(next);
        return () => { cancelled = true; };
    }, []);

    return (
        <ToastProvider>
        <Routes>
            <Route element={<Layout />}>
                <Route index element={<Prospects />} />
                <Route path="/meetings" element={<Suspense fallback={<PageLoading />}><Meetings /></Suspense>} />
                <Route path="/confirmed" element={<Suspense fallback={<PageLoading />}><Confirmed /></Suspense>} />
                <Route path="/not-interested" element={<Suspense fallback={<PageLoading />}><NotInterested /></Suspense>} />
                <Route path="/transferred-aif" element={<Suspense fallback={<PageLoading />}><TransferredAif /></Suspense>} />
                <Route path="/from-aif" element={<Suspense fallback={<PageLoading />}><FromAif /></Suspense>} />
                <Route path="/website-leads" element={<Suspense fallback={<PageLoading />}><WebsiteLeads /></Suspense>} />
                <Route path="/analytics" element={<Suspense fallback={<PageLoading />}><Analytics /></Suspense>} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </ToastProvider>
    );
}
