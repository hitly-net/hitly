// Explicit React import: keeps these templates working under both the
// classic JSX transform (tsx under the app tsconfig) and the automatic
// runtime (Next build, react-jsx).
import * as React from 'react'
import type { ReactElement, ReactNode } from 'react'
import { Link, Section, Text } from '@react-email/components'
import { render } from '@react-email/render'
import { BRAND_COLOR, HITLY_NAME, MUTED_COLOR } from './brand'
import { EMAIL_FONT_STACK, EmailLayout, MetaRow, OpenInHitlyButton } from './layout'
import { extractDecisionEmailContent, type DecisionEmailContent } from './decision-content'

export type RenderedEmail = { subject: string; text: string; html: string }

const TEXT_FOOTER_SEPARATOR = '\n-- \n'

function textFooter(context?: string | null, options?: { noLink?: boolean }): string {
  const lines = [`${HITLY_NAME} — Human decisions for your agents.`]
  if (context) lines.push(context)
  lines.push('You do not need to reply to this email.')
  if (!options?.noLink) lines.push('https://hitly.net')
  return TEXT_FOOTER_SEPARATOR + lines.join('\n') + '\n'
}

function PlainLink({ href }: { href: string }) {
  return (
    <Text style={{ margin: '4px 0 0', fontSize: '13px', lineHeight: '20px', wordBreak: 'break-all' }}>
      or paste this link into your browser:{' '}
      <Link href={href} style={{ color: BRAND_COLOR, textDecoration: 'none' }}>
        {href}
      </Link>
    </Text>
  )
}

function Body({ children }: { children: ReactNode }) {
  return <Section style={{ fontFamily: EMAIL_FONT_STACK }}>{children}</Section>
}

// ---------------------------------------------------------------------------
// Decision needed (ask / approval)
// ---------------------------------------------------------------------------

export type DecisionNeededArgs = {
  appUrl: string
  approvalId: string
  greetingName?: string | null
  projectName?: string | null
  envelope?: Record<string, unknown> | null
  origin?: Record<string, unknown> | null
  requestedByKey?: string | null
  expiresAt?: Date | string | null
  now?: Date
  /**
   * Set when the item reached this reviewer through a delegation: who handed
   * it off, plus the optional note the delegator wrote. The note is free text
   * from a project member — the host normalises it (trim, control chars,
   * length) before it gets here, and the renderer escapes it like any value.
   */
  delegation?: { delegatedByName?: string | null; note?: string | null } | null
}

function delegatedByLabel(delegation: NonNullable<DecisionNeededArgs['delegation']>): string {
  return delegation.delegatedByName?.trim() || 'Another reviewer'
}

function decisionLink(appUrl: string, approvalId: string): string {
  return new URL(`/inbox/${encodeURIComponent(approvalId)}`, appUrl).toString()
}

function headline(content: DecisionEmailContent): string {
  return content.question ?? 'A decision is waiting for you in HITLy.'
}

function DecisionNeededView({
  appUrl,
  link,
  greetingName,
  content,
  delegation,
}: {
  appUrl: string
  link: string
  greetingName?: string | null
  content: DecisionEmailContent
  delegation?: DecisionNeededArgs['delegation']
}) {
  return (
    <EmailLayout appUrl={appUrl} preview={headline(content)} footerContext="You are the reviewer we sent this to.">
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi{greetingName ? ` ${greetingName}` : ''},</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          {headline(content)}
        </Text>
        <Section>
          {content.projectName ? <MetaRow label="Project" value={content.projectName} /> : null}
          {content.askedBy ? <MetaRow label="Asked by" value={content.askedBy} /> : null}
          {delegation ? <MetaRow label="Delegated by" value={delegatedByLabel(delegation)} /> : null}
          {delegation?.note ? <MetaRow label="Note" value={delegation.note} /> : null}
          {content.deadlineLabel ? <MetaRow label="Deadline" value={content.deadlineLabel} /> : null}
        </Section>
        <OpenInHitlyButton href={link} />
        <PlainLink href={link} />
      </Body>
    </EmailLayout>
  )
}

export async function renderDecisionNeededEmail(args: DecisionNeededArgs): Promise<RenderedEmail> {
  const content = extractDecisionEmailContent(args)
  const link = decisionLink(args.appUrl, args.approvalId)
  const html = await render(
    <DecisionNeededView
      appUrl={args.appUrl}
      link={link}
      greetingName={args.greetingName}
      content={content}
      delegation={args.delegation}
    />,
  )
  const lines = [`Hi${args.greetingName ? ` ${args.greetingName}` : ''},`, '', headline(content), '']
  if (content.projectName) lines.push(`Project: ${content.projectName}`)
  if (content.askedBy) lines.push(`Asked by: ${content.askedBy}`)
  if (args.delegation) lines.push(`Delegated by: ${delegatedByLabel(args.delegation)}`)
  if (args.delegation?.note) lines.push(`Note: ${args.delegation.note}`)
  if (content.deadlineLabel) lines.push(`Deadline: ${content.deadlineLabel}`)
  lines.push('', 'Open in HITLy:', link, '')
  return { subject: content.subject, text: lines.join('\n') + textFooter(), html }
}

// ---------------------------------------------------------------------------
// Workspace invite
// ---------------------------------------------------------------------------

export type InviteEmailArgs = {
  appUrl: string
  workspaceName: string
  /** One-time accept link (the invite token). The only place a token appears. */
  link: string
  inviteeEmail: string
  ttlDays: number
}

function InviteView({ appUrl, workspaceName, link }: { appUrl: string; workspaceName: string; link: string }) {
  return (
    <EmailLayout appUrl={appUrl} preview={`You're invited to join ${workspaceName} on HITLy.`} footerContext={`You were invited to ${workspaceName}.`}>
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          You've been invited to join {workspaceName} on HITLy.
        </Text>
        <Text style={{ margin: '0 0 8px' }}>
          Accept the invite to create an account for this email address, or sign in if you already have one.
        </Text>
        <OpenInHitlyButton href={link} />
        <PlainLink href={link} />
      </Body>
    </EmailLayout>
  )
}

export async function renderInviteEmail(args: InviteEmailArgs): Promise<RenderedEmail> {
  const html = await render(
    <InviteView appUrl={args.appUrl} workspaceName={args.workspaceName} link={args.link} />,
  )
  const text = [
    'Hi,',
    '',
    `You've been invited to join ${args.workspaceName} on HITLy.`,
    '',
    'Open this link to accept. You can create an account for this email address, or sign in if you already have one:',
    '',
    args.link,
    '',
    `This invite is for ${args.inviteeEmail} only, can be used once, and expires in ${args.ttlDays} days.`,
    'If you were not expecting it, you can ignore this email.',
    '',
  ].join('\n')
  return {
    subject: `You're invited to ${args.workspaceName} on HITLy`,
    text: text + textFooter(`You were invited to ${args.workspaceName}.`),
    html,
  }
}

// ---------------------------------------------------------------------------
// Added to workspace (existing account, no token)
// ---------------------------------------------------------------------------

export type AddedToWorkspaceArgs = { appUrl: string; workspaceName: string }

function AddedToWorkspaceView({ appUrl, workspaceName }: { appUrl: string; workspaceName: string }) {
  return (
    <EmailLayout appUrl={appUrl} preview={`You've been added to ${workspaceName} on HITLy.`} footerContext={`You were added to ${workspaceName}.`}>
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          You've been added to {workspaceName} on HITLy.
        </Text>
        <Text style={{ margin: '0 0 8px' }}>Sign in to see the projects you can work on.</Text>
        <OpenInHitlyButton href={appUrl} />
        <PlainLink href={appUrl} />
      </Body>
    </EmailLayout>
  )
}

export async function renderAddedToWorkspaceEmail(args: AddedToWorkspaceArgs): Promise<RenderedEmail> {
  const html = await render(<AddedToWorkspaceView appUrl={args.appUrl} workspaceName={args.workspaceName} />)
  const text = [
    'Hi,',
    '',
    `You've been added to ${args.workspaceName} on HITLy.`,
    '',
    'Sign in to get started:',
    '',
    args.appUrl,
    '',
  ].join('\n')
  return {
    subject: `You've been added to ${args.workspaceName} on HITLy`,
    text: text + textFooter(`You were added to ${args.workspaceName}.`),
    html,
  }
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

export type PasswordResetArgs = { appUrl: string; link: string; ttlHours?: number }

function PasswordResetView({ appUrl, link, ttlMinutes }: { appUrl: string; link: string; ttlMinutes: number }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Reset your HITLy password"
      footerContext="You (or someone else) asked to reset the password for your HITLy account."
    >
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          Someone asked to reset the password for your HITLy account.
        </Text>
        <Text style={{ margin: '0 0 8px' }}>
          Choose a new password with the button below. The link expires in {ttlMinutes} minutes. If you did not ask
          for this, you can ignore this email — your password stays unchanged.
        </Text>
        <OpenInHitlyButton href={link} />
        <PlainLink href={link} />
      </Body>
    </EmailLayout>
  )
}

export async function renderPasswordResetEmail(args: PasswordResetArgs): Promise<RenderedEmail> {
  const ttlMinutes = args.ttlHours === undefined ? 60 : Math.round(args.ttlHours * 60)
  const html = await render(<PasswordResetView appUrl={args.appUrl} link={args.link} ttlMinutes={ttlMinutes} />)
  const text = [
    'Someone asked to reset the password for your HITLy account.',
    '',
    `Open this link to choose a new password (it expires in ${ttlMinutes} minutes):`,
    '',
    args.link,
    '',
    'If you did not ask for this, you can ignore this email.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: Reset your password',
    text: text + textFooter('You (or someone else) asked to reset the password for your HITLy account.'),
    html,
  }
}

// ---------------------------------------------------------------------------
// Email change: verification (new address) + notice (old address)
// ---------------------------------------------------------------------------

export type EmailChangeVerifyArgs = { appUrl: string; link: string; ttlHours: number }

function EmailChangeVerifyView({ appUrl, link, ttlHours }: { appUrl: string; link: string; ttlHours: number }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Confirm your new email address"
      footerContext="Someone asked to use this address for a HITLy account."
    >
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          Someone asked to use this address for a HITLy account.
        </Text>
        <Text style={{ margin: '0 0 8px' }}>
          Confirm the change with the button below. The link expires in {ttlHours} hours. If you did not ask for
          this, you can ignore this email — your account keeps its current address.
        </Text>
        <OpenInHitlyButton href={link} />
        <PlainLink href={link} />
      </Body>
    </EmailLayout>
  )
}

export async function renderEmailChangeVerificationEmail(args: EmailChangeVerifyArgs): Promise<RenderedEmail> {
  const html = await render(
    <EmailChangeVerifyView appUrl={args.appUrl} link={args.link} ttlHours={args.ttlHours} />,
  )
  const text = [
    'Someone asked to use this address for a HITLy account.',
    '',
    `Open this link to confirm the change (it expires in ${args.ttlHours} hours):`,
    '',
    args.link,
    '',
    'If you did not ask for this, you can ignore this email.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: Confirm your new email address',
    text: text + textFooter('Someone asked to use this address for a HITLy account.'),
    html,
  }
}

export type SecurityNoticeArgs = { appUrl: string }

function SecurityNoticeView({ appUrl, headlineText, body }: { appUrl: string; headlineText: string; body: ReactNode }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={headlineText}
      footerContext="This is a security notice about your HITLy account."
      linksDisabled
    >
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>{headlineText}</Text>
        {body}
        <Text style={{ margin: '16px 0 0', fontSize: '13px', color: MUTED_COLOR }}>
          If this was not you, reset your password immediately from the HITLy sign-in page.
        </Text>
      </Body>
    </EmailLayout>
  )
}

export async function renderEmailChangedNoticeEmail(args: SecurityNoticeArgs): Promise<RenderedEmail> {
  const html = await render(
    <SecurityNoticeView
      appUrl={args.appUrl}
      headlineText="The email address for your HITLy account was changed."
      body={
        <Text style={{ margin: 0 }}>
          This is a confirmation email. It carries no link or code — nothing else to do unless this was not you.
        </Text>
      }
    />,
  )
  const text = [
    'The email address for your HITLy account was changed.',
    '',
    'If this was not you, reset your password immediately from the HITLy sign-in page.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: Your email address was changed',
    // Security notice: no links at all, in the text or the HTML.
    text: text + textFooter('This is a security notice about your HITLy account.', { noLink: true }),
    html,
  }
}

// ---------------------------------------------------------------------------
// Public sign-up email verification
// ---------------------------------------------------------------------------

export type EmailVerificationArgs = { appUrl: string; link: string; ttlHours: number }

function EmailVerificationView({ appUrl, link, ttlHours }: { appUrl: string; link: string; ttlHours: number }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Verify your email address"
      footerContext="This message was sent because a HITLy account was created for this address."
    >
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          Confirm this email address for your HITLy account.
        </Text>
        <Text style={{ margin: '0 0 8px' }}>
          Open the link below and press Confirm. The link expires in {ttlHours} hours and works once. If you did not
          create a HITLy account, you can ignore this email.
        </Text>
        <OpenInHitlyButton href={link} />
        <PlainLink href={link} />
      </Body>
    </EmailLayout>
  )
}

export async function renderEmailVerificationEmail(args: EmailVerificationArgs): Promise<RenderedEmail> {
  const html = await render(<EmailVerificationView appUrl={args.appUrl} link={args.link} ttlHours={args.ttlHours} />)
  const text = [
    'Confirm this email address for your HITLy account.',
    '',
    `Open this link and press Confirm (it expires in ${args.ttlHours} hours and works once):`,
    '',
    args.link,
    '',
    'If you did not create a HITLy account, you can ignore this email.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: Verify your email address',
    text: text + textFooter('This message was sent because a HITLy account was created for this address.'),
    html,
  }
}

export async function renderPasswordChangedEmail(args: SecurityNoticeArgs): Promise<RenderedEmail> {
  const html = await render(
    <SecurityNoticeView
      appUrl={args.appUrl}
      headlineText="The password for your HITLy account was changed."
      body={
        <Text style={{ margin: 0 }}>
          All other sessions were signed out; this device stays signed in. This email carries no link or code.
        </Text>
      }
    />,
  )
  const text = [
    'The password for your HITLy account was changed.',
    '',
    'All other sessions were signed out; this device stays signed in.',
    '',
    'If this was not you, reset your password immediately from the HITLy sign-in page.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: Your password was changed',
    // Security notice: no links at all, in the text or the HTML.
    text: text + textFooter('This is a security notice about your HITLy account.', { noLink: true }),
    html,
  }
}

// ---------------------------------------------------------------------------
// Account deleted (permanent) — confirmation to the deleted address
// ---------------------------------------------------------------------------

export async function renderAccountDeletedEmail(args: SecurityNoticeArgs): Promise<RenderedEmail> {
  const html = await render(
    <EmailLayout
      appUrl={args.appUrl}
      preview="Your HITLy account has been deleted"
      footerContext="This is a confirmation about a deleted HITLy account."
      linksDisabled
    >
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          Your HITLy account has been deleted.
        </Text>
        <Text style={{ margin: '0 0 12px' }}>
          This is permanent. There is no grace period and nothing is recoverable: the account, its sign-in
          credentials, its sessions and the workspaces that belonged to it alone are gone.
        </Text>
        <Text style={{ margin: 0 }}>
          If you did not request this, contact the operator of this HITLy instance immediately. This email
          carries no link or code.
        </Text>
      </Body>
    </EmailLayout>,
  )
  const text = [
    'Your HITLy account has been deleted.',
    '',
    'This is permanent. There is no grace period and nothing is recoverable: the account, its sign-in',
    'credentials, its sessions and the workspaces that belonged to it alone are gone.',
    '',
    'If you did not request this, contact the operator of this HITLy instance immediately.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: Your account has been deleted',
    // Confirmation notice: no links at all, in the text or the HTML.
    text: text + textFooter('This is a confirmation about a deleted HITLy account.', { noLink: true }),
    html,
  }
}

// ---------------------------------------------------------------------------
// A member deleted their account — API key review notice for workspace admins
// ---------------------------------------------------------------------------

export type MemberDeletedAccountArgs = { appUrl: string; workspaceName: string }

export async function renderMemberDeletedAccountApiKeyReviewEmail(
  args: MemberDeletedAccountArgs,
): Promise<RenderedEmail> {
  const workspaceName = args.workspaceName.trim() || 'your workspace'
  const html = await render(
    <EmailLayout
      appUrl={args.appUrl}
      preview={`A member deleted their HITLy account from ${workspaceName}`}
      footerContext="This notice was sent to the administrators of a HITLy workspace."
      linksDisabled
    >
      <Body>
        <Text style={{ margin: '0 0 14px' }}>Hi,</Text>
        <Text style={{ margin: '0 0 16px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 }}>
          A member deleted their account; review your API keys.
        </Text>
        <Text style={{ margin: '0 0 12px' }}>
          Someone who belonged to {workspaceName} deleted their HITLy account. Their membership is gone, but
          the project API keys of {workspaceName} were kept, because other members may still depend on them.
        </Text>
        <Text style={{ margin: 0 }}>
          Please review the project API keys and revoke any that only that member created or used. This email
          carries no link or code.
        </Text>
      </Body>
    </EmailLayout>,
  )
  const text = [
    'A member deleted their account; review your API keys.',
    '',
    `Someone who belonged to ${workspaceName} deleted their HITLy account. Their membership is gone, but the`,
    `project API keys of ${workspaceName} were kept, because other members may still depend on them.`,
    '',
    'Please review the project API keys and revoke any that only that member created or used.',
    '',
  ].join('\n')
  return {
    subject: `HITLy: A member deleted their account — review your API keys (${workspaceName})`,
    // Security-adjacent notice: no links at all, in the text or the HTML.
    text: text + textFooter('This notice was sent to the administrators of a HITLy workspace.', { noLink: true }),
    html,
  }
}

// ---------------------------------------------------------------------------
// Passkey-added security notice
// ---------------------------------------------------------------------------

export async function renderPasskeyAddedEmail(args: SecurityNoticeArgs): Promise<RenderedEmail> {
  const html = await render(
    <SecurityNoticeView
      appUrl={args.appUrl}
      headlineText="A passkey was added to your HITLy account."
      body={
        <Text style={{ margin: 0 }}>
          If this was not you, sign in and remove the passkey from Settings → Security, then change your password.
          This email carries no link or code.
        </Text>
      }
    />,
  )
  const text = [
    'A passkey was added to your HITLy account.',
    '',
    'If this was not you, sign in and remove the passkey from Settings → Security, then change your password.',
    'If you cannot sign in, reset your password from the HITLy sign-in page.',
    '',
  ].join('\n')
  return {
    subject: 'HITLy: A passkey was added to your account',
    // Security notice: no links at all, in the text or the HTML.
    text: text + textFooter('This is a security notice about your HITLy account.', { noLink: true }),
    html,
  }
}
