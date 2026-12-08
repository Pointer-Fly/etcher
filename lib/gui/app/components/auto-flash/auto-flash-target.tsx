import * as React from 'react';
import * as i18next from 'i18next';
import styled from 'styled-components';
import DriveSvg from '../../../assets/drive.svg';
import { colors, theme } from '../../theme';
import type { getState } from '../../modules/auto-flash';

const Target = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	display: flex;
	flex-direction: column;
	align-items: center;
	width: 100%;
	min-width: 0;
	color: ${colors.warmWhite};
	font: 13px/1.5 ${theme.font};
	text-align: center;
`;
const Status = styled.div<
	React.HTMLAttributes<HTMLDivElement> & { $phase: string }
>`
	margin-top: 22px;
	font-size: 16px;
	font-weight: 600;
	width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: ${(props) =>
		props.$phase === 'completed'
			? '#b8f5c9'
			: props.$phase === 'failed'
				? '#ffc7d8'
				: colors.warmWhite};
`;
const Detail = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	margin-top: 4px;
	width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: #d0c4d6;
`;

export function AutoFlashTarget({
	state,
	step,
	percentage,
}: {
	state: ReturnType<typeof getState>;
	step?: string;
	percentage?: number;
}) {
	const phase = state.cyclePhase;
	const name =
		state.cycleDrives.length > 1
			? i18next.t('autoFlash.targetCount', { count: state.cycleDrives.length })
			: state.selectedDrive;
	const title =
		phase === 'writing' ? name : i18next.t(`autoFlash.cycle.${phase}`);
	const detail =
		phase === 'writing'
			? `${i18next.t(step === 'verifying' ? 'autoFlash.verifyingDrive' : 'autoFlash.busy')}${Number.isFinite(percentage) ? ` · ${percentage}%` : ''}`
			: phase === 'waiting'
				? i18next.t('autoFlash.insertDrive')
				: name;
	return (
		<Target role="status" aria-live="polite" data-testid="auto-flash-target">
			<DriveSvg
				width="40px"
				style={{ opacity: phase === 'waiting' ? 0.5 : 1 }}
			/>
			<Status $phase={phase} title={title}>
				{title}
			</Status>
			<Detail title={detail}>{detail}</Detail>
			{phase !== 'waiting' && phase !== 'writing' && (
				<Detail>{i18next.t('autoFlash.removeDrive')}</Detail>
			)}
		</Target>
	);
}
