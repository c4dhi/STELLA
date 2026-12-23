import { motion } from 'framer-motion'
import { X } from 'lucide-react'
import ParticipantCode from './ParticipantCode'
import ProlificWarning from './ProlificWarning'

/**
 * Replaces the session screen when the participant can't connect or is cut off.
 * It has its own dark background: the page behind it is light, and the white
 * text (and the code the participant copies) must stay readable on it.
 */
interface ConnectionErrorScreenProps {
  message: string
  /** Set when the project shows participants a code. */
  code?: string
}

export default function ConnectionErrorScreen({ message, code }: ConnectionErrorScreenProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className="fixed inset-0 flex items-center justify-center z-10 p-6 bg-black"
    >
      <div className="max-w-md w-full text-center">
        <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
          <X className="w-6 h-6 text-red-400" />
        </div>
        <h2 className="text-lg font-light text-white mb-2">Connection Error</h2>
        <p className="text-white/50 text-sm">{message}</p>
        {code && (
          <div className="mt-6">
            <p className="text-white/80 text-base mb-3">
              To report the problem, copy the code below, go back to the survey tab in your browser and paste the code there.
            </p>
            <ParticipantCode label="Your Connection Error Code" code={code} />
            <ProlificWarning />
          </div>
        )}
      </div>
    </motion.div>
  )
}
