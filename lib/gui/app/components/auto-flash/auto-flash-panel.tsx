import * as React from 'react';
import * as i18next from 'i18next';
import styled from 'styled-components';
import { colors, theme } from '../../theme';
import type { getState } from '../../modules/auto-flash';

const Panel = styled.section<React.HTMLAttributes<HTMLElement>>`
	margin: 14px 55px 0;
	padding: 10px 16px;
	border: 1px solid #514654;
	border-radius: 10px;
	background: #302a34;
	color: ${colors.warmWhite};
	font: 13px/1.5 ${theme.font};
	box-sizing: border-box;
	min-width: 0;

	@media (max-width: 700px) {
		margin-left: 24px;
		margin-right: 24px;
	}
`;

const Row = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	min-width: 0;
	flex-wrap: wrap;
`;

const Title = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	display: flex;
	align-items: center;
	gap: 10px;
	font-size: 14px;
	font-weight: 600;
	color: ${colors.warmWhite};
`;

const Badge = styled.span<
	React.HTMLAttributes<HTMLSpanElement> & { $active: boolean }
>`
	padding: 2px 8px;
	border-radius: 12px;
	font-size: 11px;
	font-weight: 500;
	background: ${(props) => (props.$active ? '#254431' : '#443b48')};
	color: ${(props) => (props.$active ? '#b8f5c9' : '#e1d8e5')};
`;

// These controls intentionally own all dark-theme states. Rendition's default
// dark text and 199px minimum button width are designed for light dialogs.
const ModeButton = styled.button<
	React.ButtonHTMLAttributes<HTMLButtonElement> & { $active: boolean }
>`
	appearance: none;
	flex: 0 0 auto;
	min-width: 128px;
	min-height: 34px;
	padding: 6px 14px;
	border: 1px solid
		${(props) => (props.$active ? '#d9a7bd' : colors.primary.background)};
	border-radius: 6px;
	background: ${(props) =>
		props.$active ? '#49323e' : colors.primary.background};
	color: ${(props) => (props.$active ? '#ffe0ee' : colors.foreground.inverse)};
	font: 600 13px/1.5 ${theme.font};
	cursor: pointer;

	&:enabled:hover {
		background: ${(props) =>
			props.$active ? '#604051' : colors.primary.hover};
	}
	&:focus-visible {
		border-color: #ffffff;
		box-shadow: 0 0 0 2px #ffffff !important;
	}
	&:disabled {
		background: #403747;
		border-color: #726578;
		color: #d3c9d9;
		cursor: not-allowed;
		opacity: 1;
	}
`;

const Message = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	margin-top: 6px;
	min-height: 28px;
	line-height: 28px;
	color: #e1d8e5;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
`;

const Controls = styled(Row)`
	margin-top: 8px;
`;

const Counter = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	display: flex;
	align-items: center;
	gap: 12px;
	color: #d0f3dc;
	font-weight: 600;
`;

const ResetButton = styled.button<
	React.ButtonHTMLAttributes<HTMLButtonElement>
>`
	appearance: none;
	border: 1px solid #81718a;
	border-radius: 4px;
	padding: 2px 10px;
	background: transparent;
	color: #e7dfee;
	font: 12px/1.5 ${theme.font};
	cursor: pointer;
	&:enabled:hover {
		background: #493e50;
		color: #ffffff;
	}
	&:disabled {
		color: #c8bccf;
		border-color: #63556a;
		cursor: not-allowed;
	}
	&:focus-visible {
		border-color: #ffffff;
		box-shadow: 0 0 0 2px #ffffff !important;
	}
`;

const VerifyLabel = styled.label<React.LabelHTMLAttributes<HTMLLabelElement>>`
	display: inline-flex;
	align-items: center;
	gap: 8px;
	color: ${colors.warmWhite};
	cursor: pointer;
	input {
		appearance: auto;
		width: 17px;
		height: 17px;
		margin: 0;
		accent-color: ${colors.primary.background};
		cursor: pointer;
		flex-shrink: 0;
	}
	input:disabled {
		cursor: not-allowed;
	}
	input:disabled + span {
		color: #cec2d4;
	}
	input:focus-visible {
		outline: 2px solid #ffffff !important;
		outline-offset: 3px;
	}
`;

const Result = styled.div<
	React.HTMLAttributes<HTMLDivElement> & {
		$kind: 'success' | 'error' | 'cancelled';
	}
>`
	display: flex;
	align-items: flex-start;
	gap: 8px;
	margin-top: 6px;
	padding: 4px 10px;
	border: 1px solid
		${(props) => (props.$kind === 'success' ? '#527b61' : '#977582')};
	border-radius: 6px;
	background: ${(props) => (props.$kind === 'success' ? '#243d2f' : '#49303c')};
	color: ${(props) => (props.$kind === 'success' ? '#c5f7d6' : '#ffe0eb')};
	> span:last-child {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
`;

const Notice = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	margin-top: 6px;
	color: #c6bacd;
	font-size: 11px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
`;

interface AutoFlashPanelProps {
	state: ReturnType<typeof getState>;
	hasImage: boolean;
	flashing: boolean;
	confirming: boolean;
	onToggle: () => void;
	onResetCount: () => void;
	onSkipVerificationChange: (value: boolean) => void;
}

export function AutoFlashPanel({
	state,
	hasImage,
	flashing,
	confirming,
	onToggle,
	onResetCount,
	onSkipVerificationChange,
}: AutoFlashPanelProps) {
	const controlsLocked = state.busy || flashing;
	const statusText =
		state.busy && state.selectedDrive
			? `${i18next.t('autoFlash.selected', { drive: state.selectedDrive })} · ${state.message}`
			: state.message || i18next.t('autoFlash.hint');
	const showResult =
		state.lastResult && !state.busy && state.cyclePhase !== 'waiting';
	return (
		<Panel
			aria-label={i18next.t('autoFlash.title')}
			data-testid="auto-flash-panel"
		>
			<Row>
				<Title>
					{i18next.t('autoFlash.title')}
					<Badge $active={state.enabled || state.busy}>
						{i18next.t(
							state.busy
								? 'autoFlash.busy'
								: state.enabled
									? 'autoFlash.active'
									: 'autoFlash.inactive',
						)}
					</Badge>
				</Title>
				<ModeButton
					type="button"
					$active={state.enabled}
					onClick={onToggle}
					disabled={
						confirming ||
						(!state.enabled &&
							(!hasImage || flashing || state.busy || !state.ready))
					}
				>
					{i18next.t(state.enabled ? 'autoFlash.disable' : 'autoFlash.enable')}
				</ModeButton>
			</Row>
			{showResult && state.lastResult ? (
				<Result
					$kind={state.lastResult.kind}
					role="status"
					aria-live="polite"
					title={state.lastResult.message}
				>
					<span aria-hidden="true">
						{state.lastResult.kind === 'success' ? '✓' : '!'}
					</span>
					<span>{state.lastResult.message}</span>
				</Result>
			) : (
				<Message role="status" aria-live="polite" title={statusText}>
					{statusText}
				</Message>
			)}
			<Controls>
				<Counter>
					<span aria-live="polite">
						{i18next.t('autoFlash.successCount', { count: state.successCount })}
					</span>
					<ResetButton
						type="button"
						disabled={controlsLocked}
						onClick={onResetCount}
					>
						{i18next.t('autoFlash.resetCount')}
					</ResetButton>
				</Counter>
				<VerifyLabel>
					<input
						type="checkbox"
						checked={state.skipVerification}
						disabled={controlsLocked}
						onChange={(event) =>
							onSkipVerificationChange(event.currentTarget.checked)
						}
					/>
					<span>{i18next.t('autoFlash.skipVerification')}</span>
				</VerifyLabel>
			</Controls>
			<Notice title={i18next.t('autoFlash.notice')}>
				{i18next.t('autoFlash.notice')}
			</Notice>
		</Panel>
	);
}
