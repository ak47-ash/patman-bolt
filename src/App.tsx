import { BrowserRouter, Outlet, Route, Routes } from 'react-router';
import { AuthProvider } from './auth/AuthProvider';
import { GuestOnly, RequireAuth, RequireClinic, RequireClinicalAccess } from './auth/guards';
import { ClinicProvider } from './clinic/ClinicProvider';
import AppShell from './components/AppShell';
import AcceptInvitePage from './pages/AcceptInvitePage';
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage';
import LoginPage from './pages/auth/LoginPage';
import ResetPasswordPage from './pages/auth/ResetPasswordPage';
import SignupPage from './pages/auth/SignupPage';
import DashboardPage from './pages/DashboardPage';
import OnboardingPage from './pages/OnboardingPage';
import PatientsPage from './pages/patients/PatientsPage';
import PatientFormPage from './pages/patients/PatientFormPage';
import PatientDetailPage from './pages/patients/PatientDetailPage';
import CalendarPage from './pages/calendar/CalendarPage';
import {
  BillingPage,
  MedicalRecordsPage,
  TreatmentNotesPage,
} from './pages/placeholders';
import TreatmentPlansPage from './pages/treatmentplans/TreatmentPlansPage';
import SettingsPage from './pages/settings/SettingsPage';

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          {/* Password recovery landing page (uses the recovery session). */}
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          {/* Public auth pages — hidden once signed in. */}
          <Route element={<GuestOnly />}>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          </Route>

          {/* Signed-in pages. The clinic context wraps every one of them:
              onboarding and accept-invite read it before the app shell exists. */}
          <Route element={<RequireAuth />}>
            <Route
              element={
                <ClinicProvider>
                  <Outlet />
                </ClinicProvider>
              }
            >
              <Route path="/onboarding" element={<OnboardingPage />} />
              <Route path="/accept-invite" element={<AcceptInvitePage />} />

              <Route element={<AppShell />}>
                <Route element={<RequireClinic />}>
                  <Route index element={<DashboardPage />} />
                  <Route path="/patients" element={<PatientsPage />} />
                  <Route path="/patients/new" element={<PatientFormPage mode="create" />} />
                  <Route path="/patients/:patientId" element={<PatientDetailPage />} />
                  <Route path="/patients/:patientId/edit" element={<PatientFormPage mode="edit" />} />
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route path="/treatment-plans" element={<TreatmentPlansPage />} />

                  <Route path="/billing" element={<BillingPage />} />
                  <Route path="/settings" element={<SettingsPage />} />

                  {/* Clinical-record modules: hidden from roles without clinical access. */}
                  <Route element={<RequireClinicalAccess />}>
                    <Route path="/medical-records" element={<MedicalRecordsPage />} />
                    <Route path="/treatment-notes" element={<TreatmentNotesPage />} />
                  </Route>
                </Route>
              </Route>
            </Route>
          </Route>

          {/* Unknown paths: send to the root, where guards route appropriately. */}
          <Route path="*" element={<FallbackRedirect />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

import { Navigate } from 'react-router';

function FallbackRedirect() {
  return <Navigate to="/" replace />;
}
