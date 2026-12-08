import * as React from 'react';
import * as i18next from 'i18next';
import { AutoFlashPanel } from './auto-flash-panel';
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
		<AutoFlashPanel
			state={state}
			hasImage={hasImage}
			flashing={flashing}
			confirming={confirming}
			onToggle={toggle}
			onResetCount={autoFlash.resetSuccessCount}
			onSkipVerificationChange={autoFlash.setSkipVerification}
		/>
	);
}
