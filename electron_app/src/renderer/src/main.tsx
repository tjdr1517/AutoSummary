import { ComposePopup } from './MessageDrafts'
import { ConfirmationDialogHost } from './ConfirmationDialog'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { MainApp } from './App'
import { OverlayApp } from './OverlayApp'
import './styles.css'
import './select.css'

const route = window.location.hash.replace(/^#\/?/, '')

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {route === 'compose' ? <ComposePopup /> : route === 'overlay' ? <OverlayApp /> : <MainApp />}
    <ConfirmationDialogHost />
  </React.StrictMode>
)
