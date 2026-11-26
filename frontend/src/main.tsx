import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { HomeScreen } from './screens/HomeScreen'
import './styles.css'

const root = document.getElementById('root')

if (!root) throw new Error('Application root is missing.')

createRoot(root).render(
  <StrictMode>
    <HomeScreen />
  </StrictMode>,
)
