import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import AuthCallback from './auth/AuthCallback'
import AuthPage from './auth/AuthPage'
import TagScan from './pages/TagScan'
import SubsamplePage from './pages/SubsamplePage'
import TransfersPage from './pages/TransfersPage'
import BatchTransferPage from './pages/BatchTransferPage'
import BoxPage from './pages/BoxPage'
import CollectionsPage from './pages/CollectionsPage'
import BatchPage from './pages/BatchPage'
import Home from './pages/Home'
import SpecimenPage, { RecordRedirect } from './pages/SpecimenPage'
import SettingsPage from './pages/SettingsPage'
import ExportPage from './pages/ExportPage'
import SpecimensPage from './pages/SpecimensPage'
import NewOutingPage from './pages/NewOutingPage'
import JoinPage from './pages/JoinPage'
import JoinPlanPage from './pages/JoinPlanPage'
import PlanPage from './pages/PlanPage'
import TemplatesPage, { TemplateEditPage } from './pages/TemplatesPage'
import EventPage from './pages/EventPage'
import FieldSheetScan from './pages/FieldSheetScan'
import TagsPage from './pages/TagsPage'
import InatCallback from './inat/InatCallback'

// Map drawing is for planning at a computer: not loaded in the field.
const PlanEditPage = lazy(() => import('./pages/PlanEditPage'))
const planEdit = (
  <Suspense fallback={null}>
    <PlanEditPage />
  </Suspense>
)

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/s/:tagId" element={<TagScan />} />
          <Route path="/subsample/:tagId" element={<SubsamplePage />} />
          <Route path="/transfers" element={<TransfersPage />} />
          <Route path="/transfer" element={<BatchTransferPage />} />
          <Route path="/box/:tagId" element={<BoxPage />} />
          <Route path="/collections" element={<CollectionsPage />} />
          <Route path="/specimen/:tagId" element={<SpecimenPage />} />
          <Route path="/record/:id" element={<RecordRedirect />} />
          <Route path="/tags" element={<TagsPage />} />
          <Route path="/tags/:batchId" element={<BatchPage />} />
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/auth/callback" element={<AuthCallback />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/export" element={<ExportPage />} />
          <Route path="/f/:tagId" element={<TagScan />} />
          <Route path="/e/:tagId" element={<FieldSheetScan />} />
          <Route path="/event/:id" element={<EventPage />} />
          <Route path="/events" element={<Navigate to="/" replace />} />
          <Route path="/outing/new" element={<NewOutingPage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/templates/:id" element={<TemplateEditPage />} />
          <Route path="/plan/new" element={planEdit} />
          <Route path="/plan/:id" element={<PlanPage />} />
          <Route path="/plan/:id/edit" element={planEdit} />
          <Route path="/plan/:id/join" element={<JoinPlanPage />} />
          <Route path="/join/:id" element={<JoinPage />} />
          <Route path="/specimens" element={<SpecimensPage />} />
          <Route path="/inat/callback" element={<InatCallback />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
