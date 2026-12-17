import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/ui/toast';
import Layout from './components/Layout';
import Prospects from './pages/Prospects';
import Meetings from './pages/Meetings';
import Analytics from './pages/Analytics';
import NotInterested from './pages/NotInterested';
import Confirmed from './pages/Confirmed';
import TransferredAif from './pages/TransferredAif';
import FromAif from './pages/FromAif';
import WebsiteLeads from './pages/WebsiteLeads';

// Sign-in is the Niveshaay dashboard's: by the time this renders, the dashboard has checked the
// login and the CRM section (main.jsx loaded who it is).

export default function App() {
    return (
        <ToastProvider>
        <Routes>
            <Route element={<Layout />}>
                <Route index element={<Prospects />} />
                <Route path="/meetings" element={<Meetings />} />
                <Route path="/confirmed" element={<Confirmed />} />
                <Route path="/not-interested" element={<NotInterested />} />
                <Route path="/transferred-aif" element={<TransferredAif />} />
                <Route path="/from-aif" element={<FromAif />} />
                <Route path="/website-leads" element={<WebsiteLeads />} />
                <Route path="/analytics" element={<Analytics />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </ToastProvider>
    );
}
