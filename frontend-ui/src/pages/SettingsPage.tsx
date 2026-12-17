import { useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { useThemeStore } from '../store/themeStore'
import AppHeader from '../components/layout/AppHeader'
import SettingsSidebar, { type SettingsSection } from '../components/settings/SettingsSidebar'
import ProfileSection from '../components/settings/ProfileSection'
import PreferencesSection from '../components/settings/PreferencesSection'
import PlanBuilderSection from '../components/settings/PlanBuilderSection'
import PersonasSection from '../components/settings/PersonasSection'
import SurveyTemplatesSection from '../components/settings/SurveyTemplatesSection'
import EnvVarBuilderSection from '../components/settings/EnvVarBuilderSection'
import AgentLibrarySection from '../components/settings/AgentLibrarySection'
import InboxSection from '../components/settings/InboxSection'
import AdminDashboardSection from '../components/settings/AdminDashboardSection'
import AgentConfigSection from '../components/settings/AgentConfigSection'
import AnalyticsSection from '../components/settings/AnalyticsSection'
import PlatformSettingsSection from '../components/settings/PlatformSettingsSection'
import McpAccessSection from '../components/settings/McpAccessSection'
import ConnectorsSection from '../components/settings/ConnectorsSection'
import AgentReviewSection from '../components/settings/AgentReviewSection'
import { useAuthStore } from '../store/authStore'

const validSections: SettingsSection[] = ['profile', 'preferences', 'personas', 'plan-builder', 'survey-templates', 'agent-configs', 'env-vars', 'agent-library', 'inbox', 'analytics', 'admin', 'platform', 'mcp', 'connectors', 'agent-review']

// Animation variants for page transitions
const pageVariants = {
  initial: {
    opacity: 0,
    y: 20,
    scale: 0.98
  },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.3,
      ease: [0.25, 0.46, 0.45, 0.94] as const
    }
  },
  exit: {
    opacity: 0,
    y: -10,
    scale: 0.98,
    transition: {
      duration: 0.2
    }
  }
}

export default function SettingsPage() {
  const navigate = useNavigate()
  const { section } = useParams<{ section?: string }>()
  const { resolvedTheme, initializeTheme } = useThemeStore()
  const { user } = useAuthStore()
  const isDark = resolvedTheme === 'dark'
  const isSystemAdmin = user?.isSystemAdmin ?? false

  // Validate and normalize section param
  // Admin section requires system admin privileges
  const activeSection: SettingsSection = (() => {
    if (!validSections.includes(section as SettingsSection)) {
      return 'profile'
    }
    if ((section === 'admin' || section === 'analytics' || section === 'platform' || section === 'agent-review') && !isSystemAdmin) {
      return 'profile'
    }
    return section as SettingsSection
  })()

  // Below `md` there's only room for the sidebar or the section, not both
  // (#102): the bare `/settings` route shows the list, `/settings/:section`
  // shows that section full-width with a way back to the list.
  const hasSection = Boolean(section)

  useEffect(() => {
    initializeTheme()
  }, [initializeTheme])

  const handleSectionChange = (newSection: SettingsSection) => {
    navigate(`/settings/${newSection}`)
  }

  const handleBackToList = () => {
    navigate('/settings')
  }

  const renderContent = () => {
    switch (activeSection) {
      case 'profile':
        return <ProfileSection />
      case 'preferences':
        return <PreferencesSection />
      case 'personas':
        return <PersonasSection />
      case 'plan-builder':
        return <PlanBuilderSection />
      case 'survey-templates':
        return <SurveyTemplatesSection />
      case 'agent-configs':
        return <AgentConfigSection />
      case 'env-vars':
        return <EnvVarBuilderSection />
      case 'agent-library':
        return <AgentLibrarySection />
      case 'inbox':
        return <InboxSection />
      case 'analytics':
        return isSystemAdmin ? <AnalyticsSection /> : <ProfileSection />
      case 'admin':
        return isSystemAdmin ? <AdminDashboardSection /> : <ProfileSection />
      case 'platform':
        return isSystemAdmin ? <PlatformSettingsSection /> : <ProfileSection />
      case 'agent-review':
        return isSystemAdmin ? <AgentReviewSection /> : <ProfileSection />
      case 'mcp':
        return <McpAccessSection />
      case 'connectors':
        return <ConnectorsSection />
      default:
        return <ProfileSection />
    }
  }

  return (
    <motion.div
      className={`h-screen flex flex-col transition-colors duration-200 ${
        isDark ? 'bg-surface-dark' : 'bg-surface'
      }`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3 }}
    >
      <AppHeader
        showBackButton
        backPath="/dashboard"
        backLabel="Dashboard"
      />

      <div className="flex-1 flex justify-center overflow-hidden">
        <div className="w-full max-w-6xl flex">
          {/* Sidebar: full-width list below `md` until a section is picked */}
          <div className={hasSection ? 'hidden md:flex' : 'flex w-full md:w-auto'}>
            <SettingsSidebar
              activeSection={activeSection}
              onSectionChange={handleSectionChange}
            />
          </div>

          {/* Main Content: full-width below `md` once a section is picked */}
          <main className={`flex-1 overflow-y-auto overflow-x-hidden p-4 md:p-8 ${
            hasSection ? 'flex' : 'hidden md:flex'
          } flex-col ${
            isDark ? 'bg-surface-dark' : 'bg-surface'
          }`}>
            <button
              type="button"
              onClick={handleBackToList}
              className={`md:hidden self-start flex items-center gap-1 mb-4 text-body-sm transition-colors ${
                isDark
                  ? 'text-content-inverse-secondary hover:text-content-inverse'
                  : 'text-content-secondary hover:text-content'
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M15 18l-6-6 6-6" />
              </svg>
              Settings
            </button>
            <AnimatePresence mode="wait">
              <motion.div
                key={activeSection}
                variants={pageVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                // min-h, not h: a fixed height let long sections overflow it, so
                // the bottom padding ended up behind the content, not after it.
                className="min-h-full pb-12"
              >
                {renderContent()}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
    </motion.div>
  )
}
