import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.jsx'
import { loadMe } from './services/api'

// Who is signed in comes from the dashboard (through /crm-app/api/auth/me) before anything renders.
const root = createRoot(document.getElementById('root'))
loadMe()
  .then(() => root.render(
    <StrictMode>
      <BrowserRouter basename="/crm-app">
        <App />
      </BrowserRouter>
    </StrictMode>,
  ))
  .catch(() => root.render(
    <div style={{ padding: 32, fontFamily: 'Jost, sans-serif' }}>
      The CRM couldn&apos;t load. It may be starting up — reload the page in a minute.
    </div>,
  ))
