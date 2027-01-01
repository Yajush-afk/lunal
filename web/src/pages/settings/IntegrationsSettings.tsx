import { FaGithub, FaSlack } from 'react-icons/fa'
import { Link } from 'react-router-dom'
import { IconChevronRight } from '@/icons'
import { rowsClass, SettingsFrame } from '@/components/settings/SettingsFrame'
import { GithubState } from '@/components/settings/GithubSettings'
import PhoneText from '@/components/ui/PhoneText'
import { SlackState } from '@/components/settings/SlackSettings'
import { useSlackOverview } from '@/hooks/useSlack'

/** Every integration as a row: what it is, whether it's connected, and a way in. */
export default function IntegrationsSettings() {
  // Left out while it's off on this server (SLACK_ENABLED): there's nothing to do on its page.
  const slackOn = useSlackOverview().data?.enabled
  return (
    <SettingsFrame title="Integrations" description="Accounts and services Lunal works with.">
      <ul className={`${rowsClass} mt-8`}>
        <li className="px-0!">
          <Link
            to="/settings/integrations/github"
            className="flex items-center gap-3 px-4 py-3.5 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-wash"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-surface shadow-control">
              <FaGithub className="size-[18px]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium tracking-[-0.01em]">GitHub</span>
              <span className="block truncate text-[12.5px] leading-[18px] text-fg-subtle">
                <PhoneText phone="Repos and PRs">Repositories the agent clones, and where its pull requests go</PhoneText>
              </span>
            </span>
            <GithubState />
            <IconChevronRight className="size-4 shrink-0 text-fg-faint" />
          </Link>
        </li>
        {slackOn && (
          <li className="px-0!">
            <Link
              to="/settings/integrations/slack"
              className="flex items-center gap-3 px-4 py-3.5 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-wash"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-surface shadow-control">
                <FaSlack className="size-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium tracking-[-0.01em]">Slack</span>
                <span className="block truncate text-[12.5px] leading-[18px] text-fg-subtle">
                  <PhoneText phone="Tasks from Slack">Workspace installation, access policy, and personal account linking</PhoneText>
                </span>
              </span>
              <SlackState />
              <IconChevronRight className="size-4 shrink-0 text-fg-faint" />
            </Link>
          </li>
        )}
      </ul>
    </SettingsFrame>
  )
}
