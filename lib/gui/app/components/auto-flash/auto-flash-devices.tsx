import * as React from 'react';
import * as i18next from 'i18next';
import styled from 'styled-components';
import type { getState } from '../../modules/auto-flash';
import { theme } from '../../theme';

const Panel = styled.section<React.HTMLAttributes<HTMLElement>>`
	margin: 14px 55px 24px;
	color: #f5eff7;
	font: 13px/1.5 ${theme.font};
	@media (max-width: 700px) {
		margin-left: 24px;
		margin-right: 24px;
	}
`;
const Header = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	margin-bottom: 10px;
	strong {
		font-size: 15px;
	}
	small {
		display: block;
		color: #c6bacd;
		overflow-wrap: anywhere;
	}
	button {
		background: #49323e;
		border: 1px solid #d9a7bd;
		border-radius: 5px;
		color: #ffe0ee;
		padding: 6px 12px;
		cursor: pointer;
		flex-shrink: 0;
	}
`;
const Device = styled.div<
	React.HTMLAttributes<HTMLDivElement> & { $failed: boolean }
>`
	padding: 10px 12px;
	margin-top: 8px;
	border: 1px solid ${(p) => (p.$failed ? '#a85e76' : '#514654')};
	border-radius: 7px;
	background: #302a34;
`;
const Line = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	display: flex;
	justify-content: space-between;
	align-items: flex-start;
	gap: 16px;
	strong {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	span {
		flex-shrink: 0;
	}
`;
const Path = styled.div<React.HTMLAttributes<HTMLDivElement>>`
	color: #c6bacd;
	font-size: 12px;
	overflow-wrap: anywhere;
	margin: 1px 0 6px;
`;
const Bar = styled.progress<
	React.ProgressHTMLAttributes<HTMLProgressElement> & { $failed: boolean }
>`
	display: block;
	width: 100%;
	height: 7px;
	border: none;
	border-radius: 4px;
	overflow: hidden;
	accent-color: ${(p) => (p.$failed ? '#eb8da8' : '#91dfad')};
	&::-webkit-progress-bar {
		background: #1d1920;
	}
	&::-webkit-progress-value {
		background: ${(p) => (p.$failed ? '#eb8da8' : '#91dfad')};
	}
`;

export function AutoFlashDevices({
	state,
	imageName,
	onCancel,
}: {
	state: ReturnType<typeof getState>;
	imageName: string;
	onCancel: () => void;
}) {
	return (
		<Panel
			aria-label={i18next.t('autoFlash.deviceProgress')}
			data-testid="auto-flash-devices"
		>
			<Header>
				<div>
					<strong>
						{i18next.t('autoFlash.targetCount', {
							count: state.cycleDrives.length,
						})}
					</strong>
					<small>{imageName}</small>
					<small>{i18next.t('autoFlash.sharedProgress')}</small>
				</div>
				{state.busy && (
					<button type="button" onClick={onCancel}>
						{i18next.t('autoFlash.cancelBatch')}
					</button>
				)}
			</Header>
			{state.cycleDrives.map((drive) => {
				const result = state.deviceResults.find(
					(entry) => entry.drive.device === drive.device,
				);
				const deviceProgress = state.deviceProgress.find(
					(entry) => entry.device === drive.device,
				)?.progress;
				const step = deviceProgress?.type;
				const percentage = deviceProgress?.percentage;
				const progress = Number.isFinite(percentage)
					? Math.max(0, Math.min(100, percentage!))
					: undefined;
				const failed =
					result?.phase === 'failed' ||
					state.failedDevices.includes(drive.device);
				const phase = failed ? 'failed' : result?.phase;
				const status = phase
					? i18next.t(`autoFlash.cycle.${phase}`)
					: i18next.t(
							step === 'verifying'
								? 'autoFlash.verifyingDrive'
								: step === 'flashing'
									? 'autoFlash.busy'
									: 'progress.starting',
						);
				const value =
					phase === 'completed' ? 100 : phase ? undefined : progress;
				return (
					<Device
						key={drive.device}
						$failed={failed}
						data-device={drive.device}
					>
						<Line>
							<strong>
								{drive.description || drive.displayName || drive.device}
							</strong>
							<span>
								{status}
								{value !== undefined ? ` · ${Math.floor(value)}%` : ''}
							</span>
						</Line>
						<Path>{drive.device}</Path>
						{!phase || phase === 'completed' ? (
							<Bar
								max={100}
								value={value}
								$failed={false}
								aria-label={`${drive.device} · ${i18next.t('autoFlash.sharedProgress')}`}
							/>
						) : null}
					</Device>
				);
			})}
		</Panel>
	);
}
