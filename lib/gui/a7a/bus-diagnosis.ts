export interface BusDiagnosticAttempt {
	width: 1 | 4 | 8;
	hz: number;
	isp: boolean;
	configureOk: boolean;
	usbReset: boolean;
	discovered: boolean;
	error?: string;
}

export type BusDiagnosisStatus = 'healthy' | 'fallback' | 'failed';

export interface BusDiagnosis {
	status: BusDiagnosisStatus;
	requestedWidth: number;
	activeWidth?: number;
	activeHz?: number;
	usbResetObserved: boolean;
	attempts: BusDiagnosticAttempt[];
	headline: string;
	summary: string;
	checks: string[];
	finishedAt: string;
}

export function createBusDiagnosis(
	requestedWidth: number,
	attempts: BusDiagnosticAttempt[],
	active?: BusDiagnosticAttempt,
): BusDiagnosis {
	const usbResetObserved = attempts.some((attempt) => attempt.usbReset);
	if (active && active.discovered && active.width >= Math.min(requestedWidth, 4)) {
		return {
			status: 'healthy',
			requestedWidth,
			activeWidth: active.width,
			activeHz: active.hz,
			usbResetObserved,
			attempts,
			headline: `${active.width}-bit 绑定成功`,
			summary: 'eMMC 数据总线已在目标位宽下完成枚举。',
			checks: [],
			finishedAt: new Date().toISOString(),
		};
	}

	if (active && active.discovered && active.width < requestedWidth) {
		const highLines = requestedWidth === 8 ? 'DAT4–DAT7' : 'DAT1–DAT3';
		const allLines = requestedWidth === 8 ? 'DAT1–DAT7' : 'DAT1–DAT3';
		return {
			status: 'fallback',
			requestedWidth,
			activeWidth: active.width,
			activeHz: active.hz,
			usbResetObserved,
			attempts,
			headline: `${requestedWidth}-bit 读取失败，${active.width}-bit 可以识别`,
			summary:
				`eMMC 核心、CLK、CMD 与 DAT0 基本可用；异常重点位于 ${requestedWidth}-bit 数据通道，` +
				'常见原因是虚焊、连锡、开路或信号完整性问题。',
			checks: [
				`断电后检查 ${allLines} 焊点是否存在虚焊、连锡或开路`,
				`重点检查 ${highLines}，这些数据线只在 ${requestedWidth}-bit 模式使用`,
				'补焊或修复后点击“重新扫描”，确认恢复到目标位宽',
			],
			finishedAt: new Date().toISOString(),
		};
	}

	return {
		status: 'failed',
		requestedWidth,
		usbResetObserved,
		attempts,
		headline: `${requestedWidth}-bit 与 1-bit 均无法识别`,
		summary:
			'软件无法仅凭枚举结果确定具体短路点，但芯片、供电或 CLK/CMD/DAT0 路径存在故障。',
		checks: [
			'检查 VCC/VCCQ 供电，以及芯片是否异常发热或存在电源短路',
			'检查 CLK、CMD、DAT0 焊点和相邻引脚连锡',
			'排除焊接问题后重新上电扫描，仍失败则更换 eMMC 复测',
		],
		finishedAt: new Date().toISOString(),
	};
}
