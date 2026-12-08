import * as React from 'react';
import * as i18next from 'i18next';
import { Alert, Button, Checkbox, Flex, Txt } from 'rendition';
import * as selection from '../../models/selection-state';
import * as flashState from '../../models/flash-state';
import { observe } from '../../models/store';
import * as autoFlash from '../../modules/auto-flash';
import * as dialog from '../../os/dialog';

export function AutoFlash() {
	const [state, setState] = React.useState(autoFlash.getState());
	const [hasImage, setHasImage] = React.useState(selection.hasImage());
	const [flashing, setFlashing] = React.useState(flashState.isFlashing());
	const [confirming, setConfirming] = React.useState(false);
	React.useEffect(
		() => autoFlash.subscribe(() => setState(autoFlash.getState())),
		[],
	);
	React.useEffect(
		() =>
			observe(() => {
				setHasImage(selection.hasImage());
				setFlashing(flashState.isFlashing());
			}),
		[],
	);
	const toggle = async () => {
		if (state.enabled) {
			autoFlash.disable();
			return;
		}
		const image = selection.getImage();
		if (!image || flashing || state.busy || confirming) {
			return;
		}
		setConfirming(true);
		try {
			if (
				await dialog.showWarning({
					title: i18next.t('autoFlash.title'),
					description: i18next.t('autoFlash.confirm'),
					confirmationLabel: i18next.t('autoFlash.enable'),
					rejectionLabel: i18next.t('cancel'),
				})
			) {
				if (
					!flashState.isFlashing() &&
					selection.getImage()?.path === image.path
				) {
					autoFlash.enable(image);
				}
			}
		} finally {
			setConfirming(false);
		}
	};
	return (
		<Flex flexDirection="column" mx={55} mt={16} fontSize={12}>
			<Flex alignItems="center" justifyContent="space-between">
				<Txt role="status" aria-live="polite">
					{state.message || i18next.t('autoFlash.hint')}
				</Txt>
				<Button
					ml={12}
					onClick={toggle}
					disabled={
						confirming ||
						(!state.enabled &&
							(!hasImage || flashing || state.busy || !state.ready))
					}
				>
					{i18next.t(state.enabled ? 'autoFlash.disable' : 'autoFlash.enable')}
				</Button>
			</Flex>
			<Flex mt={8} alignItems="center" justifyContent="space-between">
				<Flex alignItems="center">
					<Txt fontSize={14} bold aria-live="polite">
						{i18next.t('autoFlash.successCount', { count: state.successCount })}
					</Txt>
					<Button
						plain
						ml={8}
						disabled={state.busy || flashing}
						onClick={autoFlash.resetSuccessCount}
					>
						{i18next.t('autoFlash.resetCount')}
					</Button>
				</Flex>
				<Checkbox
					label={i18next.t('autoFlash.skipVerification')}
					checked={state.skipVerification}
					disabled={state.busy || flashing}
					onChange={() =>
						autoFlash.setSkipVerification(!state.skipVerification)
					}
				/>
			</Flex>
			{state.selectedDrive && (
				<Txt mt={4}>
					{i18next.t('autoFlash.selected', { drive: state.selectedDrive })}
				</Txt>
			)}
			{state.lastResult && (
				<Alert
					mt={8}
					mb={0}
					p={8}
					success={state.lastResult.kind === 'success'}
					danger={state.lastResult.kind === 'error'}
					role="status"
					aria-live="polite"
					style={{ boxShadow: 'none' }}
				>
					{state.lastResult.message}
				</Alert>
			)}
			<Txt mt={4}>{i18next.t('autoFlash.notice')}</Txt>
		</Flex>
	);
}
