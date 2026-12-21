import * as React from 'react';
import type { PickedImage } from './api';
import type {
	A7aLogEntry,
	A7aState,
	EmmcSnapshot,
	FormatMode,
} from './service';
import type { BusDiagnosis as BusDiagnosisInfo } from './bus-diagnosis';

const { useEffect, useMemo, useRef, useState } = React;

type Page =
	| 'overview'
	| 'speed'
	| 'format'
	| 'burn'
	| 'images'
	| 'partitions'
	| 'registers';
type IconName =
	| 'chip'
	| 'overview'
	| 'speed'
	| 'format'
	| 'burn'
	| 'tools'
	| 'partition'
	| 'image'
	| 'sliders'
	| 'refresh'
	| 'disconnect'
	| 'alert'
	| 'file'
	| 'download'
	| 'upload'
	| 'check'
	| 'erase'
	| 'search'
	| 'plug'
	| 'close'
	| 'shield';

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

const NAV_ITEMS: Array<{ id: Page; label: string; icon: IconName }> = [
	{ id: 'overview', label: '检测', icon: 'overview' },
	{ id: 'speed', label: '测速', icon: 'speed' },
	{ id: 'format', label: '格式化', icon: 'format' },
	{ id: 'burn', label: '烧录', icon: 'burn' },
	{ id: 'images', label: '工具', icon: 'tools' },
	{ id: 'partitions', label: '分区', icon: 'partition' },
	{ id: 'registers', label: '寄存器', icon: 'sliders' },
];

export function App() {
	const [state, setState] = useState<A7aState | null>(null);
	const [page, setPage] = useState<Page>('overview');
	const [initializing, setInitializing] = useState(true);
	const [selectedImage, setSelectedImage] = useState<PickedImage | null>(null);
	const [offsetSector, setOffsetSector] = useState('0');
	const [lengthMiB, setLengthMiB] = useState('16');
	const [formError, setFormError] = useState('');
	const [burnVerify, setBurnVerify] = useState(true);
	const [driverInstalling, setDriverInstalling] = useState(false);
	const [driverMessage, setDriverMessage] = useState('');

	useEffect(() => {
		let active = true;
		const unsubscribe = window.a7a.onState((next) => {
			if (active) {
				setState(next);
			}
		});
		window.a7a
			.getState()
			.then((snapshot) => {
				if (active) {
					setState(snapshot);
				}
			})
			.catch(() => undefined);
		window.a7a
			.refresh()
			.then((snapshot) => {
				if (active) {
					setState(snapshot);
				}
			})
			.catch(() => undefined)
			.finally(() => {
				if (active) {
					setInitializing(false);
				}
			});
		return () => {
			active = false;
			unsubscribe();
		};
	}, []);

	useEffect(() => {
		if (state && !state.emmc && page !== 'overview') {
			setPage('overview');
		}
	}, [state, page]);

	const emmc = state?.emmc ?? null;
	const hostConnected = Boolean(state?.connected);

	const refresh = async () => {
		setDriverMessage('');
		setState(await window.a7a.refresh());
	};

	const rescan = async () => {
		setDriverMessage('');
		setState(await window.a7a.rescanEmmc());
	};

	const diagnose = async () => {
		setDriverMessage('');
		setState(await window.a7a.diagnoseEmmc());
	};

	const disconnect = async () => {
		setState(await window.a7a.disconnect());
	};

	const clearLogs = async () => {
		setState(await window.a7a.clearLogs());
	};

	const cancel = async () => {
		setState(await window.a7a.cancel());
	};

	const chooseImage = async () => {
		setFormError('');
		const picked = await window.a7a.pickOpenImage();
		if (picked) {
			setSelectedImage(picked);
		}
	};

	const readImage = async () => {
		const values = readRangeInputs(offsetSector, lengthMiB);
		if (!values.ok) {
			setFormError(values.error);
			return;
		}
		setFormError('');
		const model = (emmc?.area.model || 'emmc').replace(/[^a-z0-9_-]/gi, '_');
		const defaultName = `${model}-lba${values.offset}-${values.length}MiB.img`;
		const filePath = await window.a7a.pickSaveImage(defaultName);
		if (!filePath) {
			return;
		}
		setState(await window.a7a.readImage(values.offset, values.length, filePath));
	};

	const writeImage = async () => {
		const offset = parseUnsignedInteger(offsetSector);
		if (offset === null) {
			setFormError('起始扇区必须是非负整数');
			return;
		}
		if (!selectedImage) {
			setFormError('请选择要写入的镜像文件');
			return;
		}
		setFormError('');
		setState(await window.a7a.writeImage(offset, selectedImage.path));
	};

	const verifyImage = async () => {
		const offset = parseUnsignedInteger(offsetSector);
		if (offset === null) {
			setFormError('起始扇区必须是非负整数');
			return;
		}
		if (!selectedImage) {
			setFormError('请选择要校验的镜像文件');
			return;
		}
		setFormError('');
		setState(await window.a7a.verifyImage(offset, selectedImage.path));
	};

	const eraseRange = async () => {
		const values = readRangeInputs(offsetSector, lengthMiB);
		if (!values.ok) {
			setFormError(values.error);
			return;
		}
		setFormError('');
		setState(await window.a7a.eraseRange(values.offset, values.length));
	};

	const formatEmmc = async (mode: FormatMode) => {
		setState(await window.a7a.formatEmmc(mode));
	};

	const runSpeedTest = async (offset: number, sizeMiB: number, cleanup: boolean) => {
		setState(await window.a7a.runSpeedTest(offset, sizeMiB, cleanup));
	};

	const burnImage = async (filePath: string, verify: boolean) => {
		setState(await window.a7a.burnImage(filePath, verify));
	};

	const acceptDroppedImage = async (file: File) => {
		const filePath = window.a7a.getPathForFile(file);
		if (!filePath) {
			return false;
		}
		const picked = await window.a7a.inspectImage(filePath);
		if (!picked) {
			return false;
		}
		setSelectedImage(picked);
		return true;
	};

	const installDriver = async () => {
		setDriverInstalling(true);
		setDriverMessage('正在请求管理员权限…');
		const result = await window.a7a.installDriver();
		setDriverMessage(result.message);
		if (result.ok) {
			await new Promise((resolve) => setTimeout(resolve, 1200));
			setState(await window.a7a.refresh());
		}
		setDriverInstalling(false);
	};

	const firmwareLabel = state?.backend || 'SKUFS 006';

	return (
		<div className="app-shell">
			<header className="titlebar">
				<div className="titlebar-brand">
					<span className="brand-mark" aria-hidden="true">
						A7
					</span>
					<span>A7A Programmer</span>
				</div>
				<div className="titlebar-meta">
					{state?.connected
						? `${firmwareLabel} · USB3`
						: firmwareLabel}
				</div>
			</header>

			<div className="app-body">
				<aside className="sidebar">
					<nav className="nav" aria-label="主导航">
						{NAV_ITEMS.map((item) => {
							const disabled = item.id !== 'overview' && !emmc;
							return (
								<button
									key={item.id}
									type="button"
									className={`nav-item ${page === item.id ? 'selected' : ''}`}
									disabled={disabled}
									aria-current={page === item.id ? 'page' : undefined}
									onClick={() => setPage(item.id)}
								>
									<Icon name={item.icon} size={17} />
									<span>{item.label}</span>
								</button>
							);
						})}
					</nav>

					<ConnectionCard
						state={state}
						onDisconnect={disconnect}
					/>
				</aside>

				{initializing && !state?.busy ? (
					<ConnectingView label="正在连接 A7A…" />
				) : state && hostConnected ? (
					<div className="workspace">
						<div className="page-column">
							{emmc ? (
								<DeviceSummary
									state={state}
									emmc={emmc}
									onRescan={rescan}
									onDiagnose={diagnose}
								/>
							) : (
								<EmptyDeviceSummary
									state={state}
									onRescan={rescan}
									onDiagnose={diagnose}
								/>
							)}
							{state.error ? <ErrorBanner message={state.error} /> : null}
							<div className="page-scroll">
								{!emmc ? (
									<EmptyOverviewPage
										state={state}
										onRescan={rescan}
										onDiagnose={diagnose}
										onCancel={cancel}
									/>
								) : page === 'overview' ? (
									<OverviewPage state={state} emmc={emmc} />
								) : null}
								{emmc && page === 'speed' ? (
									<SpeedTestPage
										state={state}
										emmc={emmc}
										onRun={runSpeedTest}
										onCancel={cancel}
									/>
								) : null}
								{emmc && page === 'format' ? (
									<FormatPage
										state={state}
										emmc={emmc}
										onFormat={formatEmmc}
										onCancel={cancel}
									/>
								) : null}
								{emmc && page === 'burn' ? (
									<BurnPage
										state={state}
										emmc={emmc}
										selectedImage={selectedImage}
										verify={burnVerify}
										onVerifyChange={setBurnVerify}
										onChooseImage={chooseImage}
										onDroppedFile={acceptDroppedImage}
										onBurn={burnImage}
										onCancel={cancel}
									/>
								) : null}
								{emmc && page === 'partitions' ? <PartitionsPage emmc={emmc} /> : null}
								{emmc && page === 'images' ? (
									<ImagesPage
										state={state}
										selectedImage={selectedImage}
										offsetSector={offsetSector}
										lengthMiB={lengthMiB}
										formError={formError}
										onChooseImage={chooseImage}
										onOffsetChange={(value) => {
											setOffsetSector(value);
											setFormError('');
										}}
										onLengthChange={(value) => {
											setLengthMiB(value);
											setFormError('');
										}}
										onRead={readImage}
										onWrite={writeImage}
										onVerify={verifyImage}
										onErase={eraseRange}
										onCancel={cancel}
									/>
								) : null}
								{emmc && page === 'registers' ? <RegistersPage emmc={emmc} /> : null}
							</div>
						</div>
						<ActivityPanel state={state} onClear={clearLogs} />
					</div>
				) : state?.busy ? (
					<ConnectingView
						label={state.progress?.label || '正在读取设备…'}
						progress={state.progress}
						onCancel={cancel}
					/>
				) : (
					<DisconnectedView
						state={state}
						onRefresh={refresh}
						onInstallDriver={installDriver}
						driverInstalling={driverInstalling}
						driverMessage={driverMessage}
						onRescan={rescan}
					/>
				)}
			</div>
		</div>
	);
}

function ConnectionCard({
	state,
	onDisconnect,
}: {
	state: A7aState | null;
	onDisconnect: () => void;
}) {
	const connected = Boolean(state?.connected);
	const model = state?.emmc?.area.model || state?.emmc?.cid.productName || '';
	return (
		<div className={`connection-card ${connected ? 'connected' : ''}`}>
			<div className="connection-main">
				<span className="connection-dot" aria-hidden="true" />
				<div className="connection-copy">
					<strong>{connected ? (model || '无芯片') : '未连接'}</strong>
					<span>
						{connected
							? `${state?.firmware?.firmware ? `SKUFS ${state.firmware.firmware}` : 'SKUFS'} · USB3`
							: 'A7A USB3'}
					</span>
				</div>
			</div>
			{connected ? (
				<button
					type="button"
					className="icon-button subtle"
					title="断开连接"
					aria-label="断开连接"
					onClick={onDisconnect}
					disabled={state?.busy}
				>
					<Icon name="disconnect" size={15} />
				</button>
			) : null}
		</div>
	);
}

function DeviceSummary({
	state,
	emmc,
	onRescan,
	onDiagnose,
}: {
	state: A7aState;
	emmc: EmmcSnapshot;
	onRescan: () => void;
	onDiagnose: () => void;
}) {
	const ext = emmc.extCsd;
	const fallback = state.busDiagnosis?.status === 'fallback' ? state.busDiagnosis : null;
	const model = emmc.area.model || emmc.cid.productName || 'eMMC';
	return (
		<section className="device-summary" aria-label="当前设备">
			<div className="device-identity">
				<div className="chip-icon" aria-hidden="true">
					<Icon name="chip" size={24} />
				</div>
				<div className="device-title">
					<strong>{model}</strong>
					<span>
						{emmc.cid.manufacturer} · {ext ? ext.mmcVersion : 'eMMC'}
					</span>
				</div>
			</div>
			<div className="summary-metrics">
				<SummaryMetric label="容量" value={formatBytes(emmc.area.bytes)} />
				<SummaryMetric
					label="接口"
					value={
						fallback
							? `${formatClockHz(fallback.activeHz ?? 0)} · ${fallback.activeWidth} bit`
							: ext
								? `${ext.interfaceMode} · ${ext.busWidthBits} bit`
								: '—'
					}
				/>
				<SummaryMetric
					label="寿命"
					value={ext ? `A ${lifeDisplay(ext.lifeA)} / B ${lifeDisplay(ext.lifeB)}` : '—'}
				/>
			</div>
			<div className="device-actions">
				<button
					type="button"
					className="btn secondary compact"
					onClick={onRescan}
					disabled={state.busy}
				>
					<Icon name="refresh" size={15} className={state.busy ? 'spin' : ''} />
					<span>重新扫描</span>
				</button>
				<button
					type="button"
					className="btn secondary compact"
					onClick={onDiagnose}
					disabled={state.busy}
					title="尝试 1-bit 降级诊断，可能触发 USB3 短暂重置"
				>
					<Icon name="alert" size={15} />
					<span>1-bit 诊断</span>
				</button>
			</div>
		</section>
	);
}

function EmptyDeviceSummary({
	state,
	onRescan,
	onDiagnose,
}: {
	state: A7aState;
	onRescan: () => void;
	onDiagnose: () => void;
}) {
	return (
		<section className="device-summary empty-device" aria-label="当前未检测到芯片">
			<div className="device-identity">
				<div className="chip-icon empty" aria-hidden="true">
					<Icon name="chip" size={24} />
				</div>
				<div className="device-title">
					<strong>未检测到 eMMC</strong>
					<span>
						{state.firmware?.firmware ? `SKUFS ${state.firmware.firmware}` : 'SKUFS'} · USB3 已连接
					</span>
				</div>
			</div>
			<div className="summary-metrics">
				<SummaryMetric label="容量" value="—" />
				<SummaryMetric label="接口" value="—" />
				<SummaryMetric label="寿命" value="—" />
			</div>
			<div className="device-actions">
				<button type="button" className="btn secondary compact" onClick={onRescan} disabled={state.busy}>
					<Icon name="refresh" size={15} className={state.busy ? 'spin' : ''} />
					<span>重新扫描</span>
				</button>
				<button
					type="button"
					className="btn secondary compact"
					onClick={onDiagnose}
					disabled={state.busy}
					title="尝试 1-bit 降级诊断，可能触发 USB3 短暂重置"
				>
					<Icon name="alert" size={15} />
					<span>1-bit 诊断</span>
				</button>
			</div>
		</section>
	);
}

function SummaryMetric({ label, value }: { label: string; value: string }) {
	return (
		<div className="summary-metric">
			<span>{label}</span>
			<strong>{value}</strong>
		</div>
	);
}

function ErrorBanner({ message }: { message: string }) {
	return (
		<div className="error-banner" role="alert">
			<Icon name="alert" size={16} />
			<span>{message}</span>
		</div>
	);
}

function BusDiagnosisCard({ diagnosis }: { diagnosis: BusDiagnosisInfo }) {
	const failed = diagnosis.status === 'failed';
	return (
		<section
			className={`diagnosis-card ${failed ? 'failed' : 'fallback'}`}
			role={failed ? 'alert' : 'status'}
		>
			<div className="diagnosis-icon" aria-hidden="true">
				<Icon name="alert" size={21} />
			</div>
			<div className="diagnosis-body">
				<div className="diagnosis-heading">
					<div>
						<span className="eyebrow">总线诊断</span>
						<h3>{diagnosis.headline}</h3>
					</div>
					<span className={`status-tag ${failed ? 'critical' : 'warning'}`}>
						<span className="status-dot" />
						{failed ? '无法识别' : `${diagnosis.activeWidth}-bit 降级`}
					</span>
				</div>
				<p>{diagnosis.summary}</p>
				{diagnosis.checks.length > 0 ? (
					<ul className="diagnosis-checks">
						{diagnosis.checks.map((check) => (
							<li key={check}>{check}</li>
						))}
					</ul>
				) : null}
				<div className="diagnosis-attempts">
					{diagnosis.attempts.map((attempt, index) => (
						<span
							key={`${attempt.width}-${attempt.hz}-${index}`}
							className={`attempt-chip ${attempt.discovered ? 'pass' : attempt.usbReset ? 'reset' : 'fail'}`}
							title={attempt.error ?? ''}
						>
							{attempt.width}-bit · {formatClockHz(attempt.hz)} ·{' '}
							{attempt.discovered ? '成功' : attempt.usbReset ? 'USB 重置' : '失败'}
						</span>
					))}
				</div>
			</div>
		</section>
	);
}

function EmptyOverviewPage({
	state,
	onCancel,
}: {
	state: A7aState;
	onRescan: () => void;
	onDiagnose: () => void;
	onCancel: () => void;
}) {
	return (
		<div className="section-stack">
			{state.busDiagnosis?.status === 'failed' ? (
				<BusDiagnosisCard diagnosis={state.busDiagnosis} />
			) : null}
			<div className="overview-grid empty-overview">
				<section className="card identity-card">
					<div className="identity-card-head">
						<div>
							<div className="eyebrow">eMMC</div>
							<h2>未检测到芯片</h2>
							<p>A7A USB3 通信正常，等待检测 eMMC</p>
						</div>
						<span className="status-tag neutral">
							<span className="status-dot" />
							空
						</span>
					</div>
					<dl className="data-grid">
						<DataItem label="厂家" value="—" />
						<DataItem label="厂家 ID" value="—" mono />
						<DataItem label="产品版本" value="—" />
						<DataItem label="序列号" value="—" mono />
						<DataItem label="生产日期" value="—" />
						<DataItem label="节点" value="—" mono />
						<DataItem label="CID" value="—" mono wide />
					</dl>
				</section>

				<section className="card">
					<h3>容量与健康</h3>
					<div className="hero-metric">
						<strong>—</strong>
						<span>—</span>
					</div>
					<LifeMeter label="寿命类型 A" used={0} />
					<LifeMeter label="寿命类型 B" used={0} />
					<div className="inline-stats">
						<div>
							<span>RPMB</span>
							<strong>—</strong>
						</div>
						<div>
							<span>Pre-EOL</span>
							<strong>—</strong>
						</div>
						<div>
							<span>RPMB 计数</span>
							<strong>—</strong>
						</div>
					</div>
				</section>

				<section className="card">
					<h3>总线与分区配置</h3>
					<dl className="stack-list">
						<DataItem label="接口模式" value="—" />
						<DataItem label="总线位宽" value="—" />
						<DataItem label="Boot 访问" value="—" />
						<DataItem label="分区设置" value="—" />
						<DataItem label="USER 写保护" value="—" />
					</dl>
				</section>

				<section className="card">
					<h3>固件</h3>
					<dl className="stack-list">
						<DataItem label="固件系列" value={state.firmware?.firmware ? `SKUFS ${state.firmware.firmware}` : 'SKUFS'} />
						<DataItem label="协议版本" value={String(state.firmware?.protocol ?? '—')} />
						<DataItem label="维护版本" value={String(state.firmwareStatus?.revision ?? '—')} />
						<DataItem label="阶段" value={String(state.firmwareStatus?.phase ?? '—')} />
						<DataItem label="启动 ID" value={shortHex(String(state.firmwareStatus?.boot ?? state.firmware?.boot ?? ''), 18)} mono />
					</dl>
				</section>

				<section className="card">
					<h3>存储区域</h3>
					<div className="area-row empty-row">
						<span className="area-label">—</span>
						<span className="area-node">未检测到芯片</span>
						<strong>—</strong>
						<span className="area-access">—</span>
					</div>
				</section>
			</div>

			<OperationProgress
				state={state}
				onCancel={onCancel}
				idleLeft="未检测到 eMMC"
				idleRight="A7A USB3 已连接"
			/>
		</div>
	);
}

function OverviewPage({ state, emmc }: { state: A7aState; emmc: EmmcSnapshot }) {
	const ext = emmc.extCsd;
	const fallback = state.busDiagnosis?.status === 'fallback' ? state.busDiagnosis : null;
	const fields = ext?.fields ?? [];
	const fieldValue = (key: string): string =>
		fields.find((item) => item.key === key)?.display ?? '—';
	const risk = !ext || ext.preEol === 0 ? 'neutral' : ext.preEol >= 3 ? 'critical' : ext.preEol === 2 ? 'warning' : 'good';
	const healthLabel =
		ext?.preEol === 1 ? '正常' : ext?.preEol === 2 ? '预警' : ext?.preEol === 3 ? '紧急' : '未报告';
	return (
		<div className="section-stack">
			{state.busDiagnosis && state.busDiagnosis.status !== 'healthy' ? (
				<BusDiagnosisCard diagnosis={state.busDiagnosis} />
			) : null}
			<div className="overview-grid">
			<section className="card identity-card">
				<div className="identity-card-head">
					<div>
						<div className="eyebrow">eMMC</div>
						<h2>{emmc.area.model || emmc.cid.productName}</h2>
						<p>
							{emmc.cid.manufacturer} · {ext ? ext.mmcVersion : 'EXT_CSD 未就绪'}
						</p>
					</div>
					<span className={`status-tag ${risk}`}>
						<span className="status-dot" aria-hidden="true" />
						{healthLabel}
					</span>
				</div>
				<dl className="data-grid">
					<DataItem label="厂家" value={emmc.cid.manufacturer} />
					<DataItem label="厂家 ID" value={`0x${emmc.cid.manufacturerId.toString(16).padStart(2, '0').toUpperCase()}`} mono />
					<DataItem label="产品版本" value={emmc.cid.productRevision || '—'} />
					<DataItem label="序列号" value={emmc.cid.serial || '—'} mono />
					<DataItem label="生产日期" value={emmc.cid.productionDate || '—'} />
					<DataItem label="节点" value={`/dev/${emmc.area.node}`} mono />
					<DataItem label="CID" value={emmc.cid.cid.toUpperCase()} mono wide />
				</dl>
			</section>

			<section className="card">
				<h3>容量与健康</h3>
				<div className="hero-metric">
					<strong>{formatBytes(emmc.area.bytes)}</strong>
					<span>{formatInteger(Math.floor(emmc.area.bytes / 512))} 个 512 B 扇区</span>
				</div>
				{ext ? (
					<>
						<LifeMeter label="寿命类型 A" used={ext.lifeA} />
						<LifeMeter label="寿命类型 B" used={ext.lifeB} />
						<div className="inline-stats">
							<div>
								<span>RPMB</span>
								<strong>{formatBytes(ext.rpmbBytes)}</strong>
							</div>
							<div>
								<span>Pre-EOL</span>
								<strong>{ext.preEol ? `${ext.preEol} · ${healthLabel}` : '未报告'}</strong>
							</div>
							<div>
								<span>RPMB 计数</span>
								<strong>
									{emmc.rpmb
										? emmc.rpmb.counter ?? emmc.rpmb.result ?? emmc.rpmb.status
										: '—'}
								</strong>
							</div>
						</div>
					</>
				) : (
					<p className="muted-empty">EXT_CSD 尚未就绪</p>
				)}
			</section>

			<section className="card">
				<h3>总线与分区配置</h3>
				<dl className="stack-list">
					<DataItem
						label="接口模式"
						value={fallback ? `降级 · ${formatClockHz(fallback.activeHz ?? 0)}` : ext?.interfaceMode ?? '—'}
					/>
					<DataItem
						label="总线位宽"
						value={fallback ? `${fallback.activeWidth} bit` : ext ? `${ext.busWidthBits} bit` : '—'}
					/>
					<DataItem label="Boot 访问" value={fieldValue('PARTITION_CONFIG')} />
					<DataItem label="分区设置" value={fieldValue('PARTITION_SETTING_COMPLETED')} />
					<DataItem label="USER 写保护" value={emmc.area.readOnly || ext?.writeProtected ? '已启用' : '未启用'} />
				</dl>
			</section>

			<section className="card">
				<h3>固件</h3>
				<dl className="stack-list">
					<DataItem label="固件系列" value={state.firmware?.firmware ? `SKUFS ${state.firmware.firmware}` : 'SKUFS'} />
					<DataItem label="协议版本" value={String(state.firmware?.protocol ?? '—')} />
					<DataItem label="维护版本" value={String(state.firmwareStatus?.revision ?? '—')} />
					<DataItem label="阶段" value={String(state.firmwareStatus?.phase ?? '—')} />
					<DataItem label="启动 ID" value={shortHex(String(state.firmwareStatus?.boot ?? state.firmware?.boot ?? ''), 18)} mono />
				</dl>
			</section>

			<section className="card">
				<h3>存储区域</h3>
				<div className="area-list">
					{emmc.areas.map((area) => (
						<div className="area-row" key={`${area.node}-${area.label}`}>
							<span className="area-label">{area.label}</span>
							<span className="area-node">/dev/{area.node}</span>
							<strong>{formatBytes(area.bytes)}</strong>
							<span className={`area-access ${area.readOnly ? 'readonly' : ''}`}>
								{area.readOnly ? '只读' : '读写'}
							</span>
						</div>
					))}
				</div>
			</section>
			</div>
		</div>
	);
}

function LifeMeter({ label, used }: { label: string; used: number }) {
	const percent = Math.min(100, Math.max(0, used * 10));
	const tone = used >= 7 ? 'critical' : used >= 4 ? 'warning' : 'good';
	return (
		<div className="life-meter">
			<div className="life-meter-head">
				<span>{label}</span>
				<strong>{used ? `${percent}%` : '未报告'}</strong>
			</div>
			<div className="meter-track" aria-hidden="true">
				<span className={tone} style={{ width: `${percent}%` }} />
			</div>
		</div>
	);
}

function DataItem({
	label,
	value,
	mono,
	wide,
}: {
	label: string;
	value: string;
	mono?: boolean;
	wide?: boolean;
}) {
	return (
		<div className={`data-item ${wide ? 'wide' : ''}`}>
			<dt>{label}</dt>
			<dd className={mono ? 'mono' : ''}>{value || '—'}</dd>
		</div>
	);
}

function PartitionsPage({ emmc }: { emmc: EmmcSnapshot }) {
	const partitions = emmc.partitions;
	return (
		<div className="section-stack">
			<div className="section-title-row">
				<h2>分区表</h2>
				<span className="count-badge">
					{emmc.partitionTable ? `${emmc.partitionTable} · ${partitions.length}` : partitions.length}
				</span>
			</div>
			{emmc.partitionsError ? (
				<div className="warning-banner">
					<Icon name="alert" size={15} />
					<span>分区表读取失败：{emmc.partitionsError}</span>
				</div>
			) : null}
			{partitions.length === 0 ? (
				<div className="empty-panel">
					<div className="empty-icon">
						<Icon name="partition" size={26} />
					</div>
					<strong>未发现分区表</strong>
					<span>{formatBytes(emmc.area.bytes)} · {formatInteger(Math.floor(emmc.area.bytes / 512))} 扇区</span>
				</div>
			) : (
				<div className="table-card">
					<table>
						<thead>
							<tr>
								<th>#</th>
								<th>名称</th>
								<th>起始 LBA</th>
								<th>结束 LBA</th>
								<th>扇区数</th>
								<th>大小</th>
							</tr>
						</thead>
						<tbody>
							{partitions.map((part) => (
								<tr key={`${part.index}-${part.firstLba}`}>
									<td className="muted">{part.index}</td>
									<td className="strong-cell">{part.name}</td>
									<td className="mono">{part.firstLba}</td>
									<td className="mono">{part.lastLba}</td>
									<td className="mono">{part.sectors}</td>
									<td className="mono">{part.sizeDisplay}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

function ImagesPage({
	state,
	selectedImage,
	offsetSector,
	lengthMiB,
	formError,
	onChooseImage,
	onOffsetChange,
	onLengthChange,
	onRead,
	onWrite,
	onVerify,
	onErase,
	onCancel,
}: {
	state: A7aState;
	selectedImage: PickedImage | null;
	offsetSector: string;
	lengthMiB: string;
	formError: string;
	onChooseImage: () => void;
	onOffsetChange: (value: string) => void;
	onLengthChange: (value: string) => void;
	onRead: () => void;
	onWrite: () => void;
	onVerify: () => void;
	onErase: () => void;
	onCancel: () => void;
}) {
	const disabled = state.busy;
	return (
		<div className="section-stack">
			<div className="section-title-row">
				<h2>镜像操作</h2>
			</div>

			<section className="card image-card">
				<div className="file-field">
					<div className="file-icon" aria-hidden="true">
						<Icon name="file" size={20} />
					</div>
					<div className="file-copy">
						<span>镜像文件</span>
						<strong title={selectedImage?.path}>
							{selectedImage ? selectedImage.name : '未选择'}
						</strong>
						{selectedImage ? (
							<small title={selectedImage.path}>
								{formatBytes(selectedImage.size)} · {selectedImage.path}
							</small>
						) : (
							<small>支持 .img、.bin、.raw、.dd</small>
						)}
					</div>
					<button
						type="button"
						className="btn secondary compact"
						onClick={onChooseImage}
						disabled={disabled}
					>
						选择…
					</button>
				</div>

				<div className="form-row">
					<label className="field">
						<span>起始扇区</span>
						<div className="input-wrap">
							<input
								type="text"
								inputMode="numeric"
								value={offsetSector}
								onChange={(event) => onOffsetChange(event.target.value.trim())}
								disabled={disabled}
								spellCheck={false}
							/>
							<em>LBA</em>
						</div>
					</label>
					<label className="field">
						<span>读取 / 擦除长度</span>
						<div className="input-wrap">
							<input
								type="text"
								inputMode="numeric"
								value={lengthMiB}
								onChange={(event) => onLengthChange(event.target.value.trim())}
								disabled={disabled}
								spellCheck={false}
							/>
							<em>MiB</em>
						</div>
					</label>
				</div>

				{formError ? (
					<div className="form-error" role="alert">
						<Icon name="alert" size={14} />
						<span>{formError}</span>
					</div>
				) : null}

				<div className="action-grid">
					<button type="button" className="btn primary" onClick={onRead} disabled={disabled}>
						<Icon name="download" size={16} />
						<span>读取</span>
					</button>
					<button
						type="button"
						className="btn primary danger-fill"
						onClick={onWrite}
						disabled={disabled || !selectedImage}
					>
						<Icon name="upload" size={16} />
						<span>写入</span>
					</button>
					<button
						type="button"
						className="btn secondary"
						onClick={onVerify}
						disabled={disabled || !selectedImage}
					>
						<Icon name="check" size={16} />
						<span>校验</span>
					</button>
					<button
						type="button"
						className="btn secondary danger-text"
						onClick={onErase}
						disabled={disabled}
					>
						<Icon name="erase" size={16} />
						<span>擦除</span>
					</button>
				</div>
			</section>

			<OperationProgress
				state={state}
				onCancel={onCancel}
				idleLeft={`LBA ${offsetSector || '—'} · ${lengthMiB || '—'} MiB`}
				idleRight={state.emmc ? `${state.emmc.area.label} · /dev/${state.emmc.area.node}` : ''}
			/>
		</div>
	);
}

function OperationProgress({
	state,
	onCancel,
	idleLeft,
	idleRight,
}: {
	state: A7aState;
	onCancel: () => void;
	idleLeft: string;
	idleRight: string;
}) {
	const progress = state.progress;
	const determinate = Boolean(progress && progress.total > 0);
	const percent =
		progress && progress.total > 0
			? Math.min(100, (progress.completed / progress.total) * 100)
			: 0;
	return (
		<div className="progress-region" aria-live="polite">
			{progress ? (
				<>
					<div className="progress-head">
						<div>
							<strong>{progress.label}</strong>
							<span>
								{determinate
									? `${formatBytes(progress.completed)} / ${formatBytes(progress.total)}`
									: '正在与设备通信'}
							</span>
						</div>
						<div className="progress-controls">
							{determinate ? <strong>{percent.toFixed(0)}%</strong> : null}
							<button type="button" className="btn ghost compact" onClick={onCancel}>
								取消
							</button>
						</div>
					</div>
					<div
						className={`progress-track ${determinate ? '' : 'indeterminate'}`}
						role="progressbar"
						aria-label={progress.label}
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={determinate ? Math.round(percent) : undefined}
					>
						<span style={determinate ? { width: `${percent}%` } : undefined} />
					</div>
				</>
			) : (
				<div className="progress-idle">
					<span>{idleLeft}</span>
					<span>{idleRight}</span>
				</div>
			)}
		</div>
	);
}

function SpeedGauge({
	value,
	mode,
	label,
}: {
	value: number;
	mode: 'idle' | 'write' | 'read';
	label: string;
}) {
	const max = 400;
	const clamped = Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
	const progress = clamped / max;
	const needleAngle = -90 + progress * 180;
	const marks = [0, 100, 200, 300, 400].map((mark) => {
		const theta = Math.PI - (mark / max) * Math.PI;
		const outer = { x: 140 + Math.cos(theta) * 105, y: 150 - Math.sin(theta) * 105 };
		const inner = { x: 140 + Math.cos(theta) * 96, y: 150 - Math.sin(theta) * 96 };
		const text = { x: 140 + Math.cos(theta) * 79, y: 150 - Math.sin(theta) * 79 + 3 };
		return { mark, outer, inner, text };
	});
	return (
		<section className={`speed-gauge-card ${mode}`} aria-label="实时速度表">
			<div className="gauge-head">
				<span>速度表</span>
				<span>{label}</span>
			</div>
			<svg className="speed-gauge" viewBox="0 0 280 170" role="img" aria-label={`${label} ${value.toFixed(1)} MiB/s`}>
				<path className="gauge-track" d="M35 150 A105 105 0 0 1 245 150" pathLength={100} />
				<path
					className="gauge-value"
					d="M35 150 A105 105 0 0 1 245 150"
					pathLength={100}
					strokeDasharray={`${progress * 100} 100`}
				/>
				{marks.map(({ mark, outer, inner, text }) => (
					<g key={mark}>
						<line
							className="gauge-tick"
							x1={inner.x}
							y1={inner.y}
							x2={outer.x}
							y2={outer.y}
						/>
						<text className="gauge-label" x={text.x} y={text.y} textAnchor="middle">
							{mark}
						</text>
					</g>
				))}
				<line
					className="gauge-needle"
					x1="140"
					y1="150"
					x2="140"
					y2="64"
					style={{
						transformOrigin: '140px 150px',
						transform: `rotate(${needleAngle}deg)`,
					}}
				/>
				<circle className="gauge-hub" cx="140" cy="150" r="8" />
			</svg>
			<div className="gauge-readout">
				<strong>{value.toFixed(1)}</strong>
				<span>MiB/s</span>
			</div>
		</section>
	);
}

function SpeedTestPage({
	state,
	emmc,
	onRun,
	onCancel,
}: {
	state: A7aState;
	emmc: EmmcSnapshot;
	onRun: (offsetSector: number, sizeMiB: number, cleanup: boolean) => Promise<void>;
	onCancel: () => void;
}) {
	const totalSectors = Math.floor(emmc.area.bytes / 512);
	const [sizeMiB, setSizeMiB] = useState('256');
	const [offset, setOffset] = useState('0');
	const [cleanup, setCleanup] = useState(true);
	const [formError, setFormError] = useState('');

	const startTest = async () => {
		const size = parseUnsignedInteger(sizeMiB);
		if (!size || size <= 0) {
			setFormError('测试大小必须是大于 0 的整数（MiB）');
			return;
		}
		const start = parseUnsignedInteger(offset);
		if (start === null) {
			setFormError('起始扇区必须是非负整数');
			return;
		}
		if (start + size * (MIB / 512) > totalSectors) {
			setFormError('测试范围超出 eMMC USER 区容量');
			return;
		}
		setFormError('');
		await onRun(start, size, cleanup);
	};

	const progress = state.progress;
	const liveRate = progress?.bytesPerSec ? progress.bytesPerSec / MIB : 0;
	const runningWrite = state.busy && progress?.label.includes('写入');
	const runningRead = state.busy && progress?.label.includes('读取');
	const mode: 'idle' | 'write' | 'read' = runningWrite
		? 'write'
		: runningRead
			? 'read'
			: state.busy
				? 'idle'
				: state.speedTest
					? 'read'
					: 'idle';
	const gaugeValue = state.busy
		? liveRate
		: state.speedTest
			? state.speedTest.readMiBPerSec
			: 0;
	const gaugeLabel = state.busy
		? progress?.label ?? '正在测速'
		: state.speedTest
			? '上次读取速度'
			: '等待测速';
	const result = state.speedTest;
	return (
		<div className="section-stack">
			<div className="section-title-row">
				<h2>读写速度测试</h2>
			</div>
			<div className="speed-layout">
				<section className="card operation-card">
					<div className="form-row speed-form-row">
						<label className="field">
							<span>测试大小</span>
							<div className="input-wrap">
								<input
									type="text"
									inputMode="numeric"
									value={sizeMiB}
									onChange={(event) => {
										setSizeMiB(event.target.value.trim());
										setFormError('');
									}}
									disabled={state.busy}
									spellCheck={false}
								/>
								<em>MiB</em>
							</div>
						</label>
						<label className="field">
							<span>起始扇区</span>
							<div className="input-wrap">
								<input
									type="text"
									inputMode="numeric"
									value={offset}
									onChange={(event) => {
										setOffset(event.target.value.trim());
										setFormError('');
									}}
									disabled={state.busy}
									spellCheck={false}
								/>
								<em>LBA</em>
							</div>
						</label>
					</div>
					<div className="option-row">
						<label className="checkbox-row">
							<input
								type="checkbox"
								checked={cleanup}
								onChange={(event) => setCleanup(event.target.checked)}
								disabled={state.busy}
							/>
							<span>测速完成后擦除测试区</span>
						</label>
					</div>
					{formError ? (
						<div className="form-error" role="alert">
							<Icon name="alert" size={14} />
							<span>{formError}</span>
						</div>
					) : null}
					<button
						type="button"
						className="btn primary action-button"
						onClick={startTest}
						disabled={state.busy}
					>
						<Icon name="speed" size={16} />
						<span>开始测速</span>
					</button>
				</section>

				<SpeedGauge value={gaugeValue} mode={mode} label={gaugeLabel} />
			</div>

			<OperationProgress
				state={state}
				onCancel={onCancel}
				idleLeft={`${sizeMiB || '—'} MiB · LBA ${offset || '—'}`}
				idleRight={`${emmc.area.model || emmc.cid.productName} · 回读 CRC32 校验`}
			/>

			{result ? (
				<section className="card result-card">
					<div className="result-head">
						<div>
							<span className="eyebrow">最近测速</span>
							<h3>{formatBytes(result.sizeBytes)} 连续读写</h3>
						</div>
						<span className="status-tag good">
							<span className="status-dot" />
							校验通过
						</span>
					</div>
					<div className="speed-results">
						<div className="speed-result">
							<span>写入速度</span>
							<strong>{result.writeMiBPerSec.toFixed(1)}</strong>
							<em>MiB/s</em>
						</div>
						<div className="speed-result">
							<span>读取速度</span>
							<strong>{result.readMiBPerSec.toFixed(1)}</strong>
							<em>MiB/s</em>
						</div>
					</div>
					<div className="result-meta">
						<span>起始 LBA {result.offsetSector}</span>
						<span>写入 {formatDurationMs(result.writeMs)}</span>
						<span>读取 {formatDurationMs(result.readMs)}</span>
						<span>CRC32 {result.crc32}</span>
						<span>{result.cleaned ? '测试区已擦除' : '测试区未擦除'}</span>
					</div>
				</section>
			) : null}
		</div>
	);
}

const FORMAT_OPTIONS: Array<{ id: FormatMode; label: string; description: string }> = [
	{
		id: 'fat32',
		label: 'FAT32 单分区',
		description: '重建 MBR 和 FAT32 文件系统',
	},
	{
		id: 'erase',
		label: '快速擦除',
		description: '丢弃 USER 区全部数据',
	},
	{
		id: 'zero',
		label: '全盘清零',
		description: '向整个 USER 区写入 0',
	},
];

function FormatPage({
	state,
	emmc,
	onFormat,
	onCancel,
}: {
	state: A7aState;
	emmc: EmmcSnapshot;
	onFormat: (mode: FormatMode) => Promise<void>;
	onCancel: () => void;
}) {
	const [mode, setMode] = useState<FormatMode>('fat32');
	const result = state.lastFormat;
	const model = emmc.area.model || emmc.cid.productName || 'eMMC';
	return (
		<div className="section-stack">
			<div className="section-title-row">
				<h2>格式化</h2>
			</div>
			<section className="card operation-card">
				<div className="format-target">
					<div className="chip-icon" aria-hidden="true">
						<Icon name="chip" size={22} />
					</div>
					<div>
						<strong>{model}</strong>
						<span>{formatBytes(emmc.area.bytes)} · USER 区</span>
					</div>
				</div>
				<div className="format-options" role="radiogroup" aria-label="格式化方式">
					{FORMAT_OPTIONS.map((option) => (
						<label
							key={option.id}
							className={`format-option ${mode === option.id ? 'selected' : ''}`}
						>
							<input
								type="radio"
								name="format-mode"
								value={option.id}
								checked={mode === option.id}
								onChange={() => setMode(option.id)}
								disabled={state.busy}
							/>
							<span>
								<strong>{option.label}</strong>
								<em>{option.description}</em>
							</span>
						</label>
					))}
				</div>
				<button
					type="button"
					className="btn primary danger-fill action-button"
					onClick={() => onFormat(mode)}
					disabled={state.busy || emmc.area.readOnly}
				>
					<Icon name="format" size={16} />
					<span>开始格式化</span>
				</button>
			</section>

			<OperationProgress
				state={state}
				onCancel={onCancel}
				idleLeft={`${model} · ${formatBytes(emmc.area.bytes)}`}
				idleRight={`${emmc.area.label} · /dev/${emmc.area.node}`}
			/>

			{result ? (
				<section className="card result-card">
					<div className="result-head">
						<div>
							<span className="eyebrow">最近格式化</span>
							<h3>
								{result.mode === 'fat32'
									? 'FAT32 单分区'
									: result.mode === 'zero'
										? '全盘清零'
										: '快速擦除'}
							</h3>
						</div>
						<span className="status-tag good">
							<span className="status-dot" />
							已完成
						</span>
					</div>
					{result.mode === 'fat32' ? (
						<dl className="result-grid">
							<DataItem label="文件系统" value={result.filesystem ?? 'FAT32'} />
							<DataItem label="卷标" value={result.volumeLabel ?? '—'} />
							<DataItem
								label="起始 LBA"
								value={String(result.partitionStartLba ?? '—')}
								mono
							/>
							<DataItem
								label="簇大小"
								value={result.clusterSizeBytes ? formatBytes(result.clusterSizeBytes) : '—'}
							/>
						</dl>
					) : null}
					<div className="result-meta">
						<span>耗时 {formatDurationMs(result.elapsedMs)}</span>
					</div>
				</section>
			) : null}
		</div>
	);
}

function BurnPage({
	state,
	emmc,
	selectedImage,
	verify,
	onVerifyChange,
	onChooseImage,
	onDroppedFile,
	onBurn,
	onCancel,
}: {
	state: A7aState;
	emmc: EmmcSnapshot;
	selectedImage: PickedImage | null;
	verify: boolean;
	onVerifyChange: (value: boolean) => void;
	onChooseImage: () => void;
	onDroppedFile: (file: File) => Promise<boolean>;
	onBurn: (filePath: string, verify: boolean) => Promise<void>;
	onCancel: () => void;
}) {
	const [dragging, setDragging] = useState(false);
	const [dropError, setDropError] = useState('');
	const model = emmc.area.model || emmc.cid.productName || 'eMMC';
	const sizeError = selectedImage
		? selectedImage.size > emmc.area.bytes
			? `镜像大于目标容量 ${formatBytes(emmc.area.bytes)}`
			: selectedImage.size === 0
				? '镜像文件为空'
				: selectedImage.size % 512 !== 0
					? '镜像大小必须是 512 字节的整数倍'
					: ''
		: '';
	const result = state.burnResult;

	const dropFile = async (event: React.DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragging(false);
		const file = event.dataTransfer.files?.[0];
		if (!file) {
			return;
		}
		setDropError('');
		const accepted = await onDroppedFile(file);
		if (!accepted) {
			setDropError('无法读取拖入的镜像文件');
		}
	};

	return (
		<div className="section-stack">
			<div className="section-title-row">
				<h2>烧录镜像</h2>
			</div>
			<section className="card burn-card">
				<div
					className={`drop-zone ${dragging ? 'dragging' : ''} ${selectedImage ? 'has-file' : ''}`}
					onDragEnter={(event) => {
						event.preventDefault();
						setDragging(true);
					}}
					onDragOver={(event) => event.preventDefault()}
					onDragLeave={() => setDragging(false)}
					onDrop={dropFile}
				>
					<div className="drop-icon" aria-hidden="true">
						<Icon name={selectedImage ? 'file' : 'upload'} size={28} />
					</div>
					<div className="drop-copy">
						{selectedImage ? (
							<>
								<strong title={selectedImage.path}>{selectedImage.name}</strong>
								<span>
									{formatBytes(selectedImage.size)} · {selectedImage.path}
								</span>
							</>
						) : (
							<>
								<strong>拖入镜像文件</strong>
								<span>支持 .img、.bin、.raw、.dd</span>
							</>
						)}
					</div>
					<button
						type="button"
						className="btn secondary compact"
						onClick={onChooseImage}
						disabled={state.busy}
					>
						选择镜像
					</button>
				</div>

				<div className="burn-target">
					<div className="chip-icon" aria-hidden="true">
						<Icon name="chip" size={22} />
					</div>
					<div>
						<span>目标设备</span>
						<strong>{model}</strong>
					</div>
					<div className="burn-target-meta">
						<span>{formatBytes(emmc.area.bytes)}</span>
						<strong>USER · LBA 0</strong>
					</div>
				</div>

				<div className="burn-footer">
					<label className="checkbox-row">
						<input
							type="checkbox"
							checked={verify}
							onChange={(event) => onVerifyChange(event.target.checked)}
							disabled={state.busy}
						/>
						<span>烧录后校验 SHA-256</span>
					</label>
					<button
						type="button"
						className="btn primary danger-fill burn-button"
						onClick={() => selectedImage && onBurn(selectedImage.path, verify)}
						disabled={state.busy || !selectedImage || Boolean(sizeError)}
					>
						<Icon name="burn" size={17} />
						<span>开始烧录</span>
					</button>
				</div>
				{dropError || sizeError ? (
					<div className="form-error" role="alert">
						<Icon name="alert" size={14} />
						<span>{dropError || sizeError}</span>
					</div>
				) : null}
			</section>

			<OperationProgress
				state={state}
				onCancel={onCancel}
				idleLeft={
					selectedImage
						? `${selectedImage.name} · ${formatBytes(selectedImage.size)}`
						: '等待选择镜像'
				}
				idleRight={`${model} · LBA 0`}
			/>

			{result ? (
				<section className="card result-card">
					<div className="result-head">
						<div>
							<span className="eyebrow">最近烧录</span>
							<h3>{result.fileName}</h3>
						</div>
						<span className={`status-tag ${result.verified ? 'good' : 'neutral'}`}>
							<span className="status-dot" />
							{result.verified ? '校验通过' : '烧录完成'}
						</span>
					</div>
					<div className="speed-results">
						<div className="speed-result">
							<span>写入速度</span>
							<strong>{result.writeMiBPerSec.toFixed(1)}</strong>
							<em>MiB/s</em>
						</div>
						<div className="speed-result">
							<span>总耗时</span>
							<strong>{formatDurationMs(result.elapsedMs)}</strong>
						</div>
					</div>
					<div className="result-meta">
						<span>{formatBytes(result.sizeBytes)}</span>
						<span>写入 {formatDurationMs(result.writeMs)}</span>
						{result.verifyMs ? <span>校验 {formatDurationMs(result.verifyMs)}</span> : null}
						<span>{result.fileName}</span>
					</div>
				</section>
			) : null}
		</div>
	);
}

function RegistersPage({ emmc }: { emmc: EmmcSnapshot }) {
	const [query, setQuery] = useState('');
	const fields = emmc.extCsd?.fields ?? [];
	const filtered = useMemo(() => {
		const normalized = query.trim().toLowerCase();
		if (!normalized) {
			return fields;
		}
		return fields.filter((field) =>
			`${field.key} ${field.display} ${field.description} 0x${field.offset.toString(16)}`
				.toLowerCase()
				.includes(normalized),
		);
	}, [fields, query]);

	if (!emmc.extCsd) {
		return (
			<div className="empty-panel">
				<div className="empty-icon">
					<Icon name="sliders" size={26} />
				</div>
				<strong>EXT_CSD 尚未就绪</strong>
			</div>
		);
	}
	return (
		<div className="section-stack">
			<div className="section-title-row">
				<h2>EXT_CSD</h2>
				<div className="search-box">
					<Icon name="search" size={14} />
					<input
						type="text"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="筛选寄存器"
						aria-label="筛选寄存器"
						spellCheck={false}
					/>
				</div>
			</div>
			<div className="table-card registers-table">
				<table>
					<thead>
						<tr>
							<th>偏移</th>
							<th>字段</th>
							<th>原始值</th>
							<th>解析</th>
							<th>说明</th>
						</tr>
					</thead>
					<tbody>
						{filtered.map((field) => (
							<tr key={field.key}>
								<td className="mono muted">0x{field.offset.toString(16).padStart(2, '0').toUpperCase()}</td>
								<td className="mono strong-cell">{field.key}</td>
								<td className="mono">{field.raw}</td>
								<td>{field.display}</td>
								<td className="muted">{field.description}</td>
							</tr>
						))}
					</tbody>
				</table>
				{filtered.length === 0 ? <div className="table-empty">没有匹配的寄存器</div> : null}
			</div>
		</div>
	);
}

function ActivityPanel({
	state,
	onClear,
}: {
	state: A7aState;
	onClear: () => void;
}) {
	const listRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const list = listRef.current;
		if (list) {
			list.scrollTop = list.scrollHeight;
		}
	}, [state.logs.length]);
	return (
		<aside className="activity-panel" aria-label="操作日志">
			<header className="activity-head">
				<h2>操作日志</h2>
				<button
					type="button"
					className="btn ghost compact"
					onClick={onClear}
					disabled={state.logs.length === 0 || state.busy}
				>
					清空
				</button>
			</header>
			<div className="activity-list" ref={listRef}>
				{state.logs.length === 0 ? (
					<div className="activity-empty">暂无记录</div>
				) : (
					state.logs.map((entry) => <LogRow key={entry.id} entry={entry} />)
				)}
			</div>
		</aside>
	);
}

function LogRow({ entry }: { entry: A7aLogEntry }) {
	return (
		<div className={`log-row ${entry.level}`}>
			<time>{entry.time}</time>
			<span className="log-dot" aria-hidden="true" />
			<p>{entry.message}</p>
		</div>
	);
}

function ConnectingView({
	label,
	progress,
	onCancel,
}: {
	label: string;
	progress?: A7aState['progress'];
	onCancel?: () => void;
}) {
	return (
		<div className="center-view">
			<div className="center-card">
				<span className="large-spinner" aria-hidden="true" />
				<strong>{label}</strong>
				{progress && progress.label !== label ? <span>{progress.label}</span> : null}
				{onCancel ? (
					<button type="button" className="btn secondary compact" onClick={onCancel}>
						取消
					</button>
				) : null}
			</div>
		</div>
	);
}

function DisconnectedView({
	state,
	onRefresh,
	onInstallDriver,
	driverInstalling,
	driverMessage,
	onRescan,
}: {
	state: A7aState | null;
	onRefresh: () => void;
	onInstallDriver: () => void;
	driverInstalling: boolean;
	driverMessage: string;
	onRescan: () => void;
}) {
	const hostConnected = Boolean(state?.connected);
	const diagnosis = state?.busDiagnosis;
	return (
		<div className="center-view">
			<div className={`disconnected-card ${diagnosis?.status === 'failed' ? 'has-diagnosis' : ''}`}>
				<div className="empty-icon large" aria-hidden="true">
					<Icon name={hostConnected ? 'chip' : 'plug'} size={32} />
				</div>
				<h1>{hostConnected ? '未检测到 eMMC' : '未连接 A7A'}</h1>
				<p>
					{hostConnected
						? '设备通信正常，但没有枚举到 eMMC USER 区。'
						: '请连接 USB3 数据线，并确认 A7A 已通电。'}
				</p>
				{state?.error ? (
					<div className="center-error" role="alert">
						<Icon name="alert" size={15} />
						<span>{state.error}</span>
					</div>
				) : null}
				{hostConnected && diagnosis?.status === 'failed' ? (
					<BusDiagnosisCard diagnosis={diagnosis} />
				) : null}
				{driverMessage ? (
					<div className="driver-message" role="status">
						{driverMessage}
					</div>
				) : null}
				<div className="center-actions">
					<button
						type="button"
						className="btn primary"
						onClick={hostConnected ? onRescan : onRefresh}
						disabled={Boolean(state?.busy)}
					>
						<Icon name="refresh" size={16} />
						<span>{hostConnected ? '重新扫描' : '扫描设备'}</span>
					</button>
					{!hostConnected ? (
						<button
							type="button"
							className="btn secondary"
							onClick={onInstallDriver}
							disabled={driverInstalling}
						>
							<Icon name="shield" size={16} />
							<span>{driverInstalling ? '正在安装…' : '安装驱动'}</span>
						</button>
					) : null}
				</div>
			</div>
		</div>
	);
}

function Icon({
	name,
	size = 18,
	className,
}: {
	name: IconName;
	size?: number;
	className?: string;
}) {
	return (
		<svg
			className={className}
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{iconContent(name)}
		</svg>
	);
}

function iconContent(name: IconName): React.ReactNode {
	switch (name) {
		case 'chip':
			return (
				<>
					<rect x="6" y="6" width="12" height="12" rx="2" />
					<path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
				</>
			);
		case 'overview':
			return (
				<>
					<rect x="3" y="3" width="7" height="7" rx="1.5" />
					<rect x="14" y="3" width="7" height="7" rx="1.5" />
					<rect x="3" y="14" width="7" height="7" rx="1.5" />
					<rect x="14" y="14" width="7" height="7" rx="1.5" />
				</>
			);
		case 'speed':
			return (
				<>
					<path d="M4 17a8 8 0 1 1 16 0" />
					<path d="m12 14 4.5-6" />
					<circle cx="12" cy="14" r="1.5" />
				</>
			);
		case 'format':
			return (
				<>
					<rect x="3" y="5" width="18" height="14" rx="2.5" />
					<path d="M7 9h4M7 13h7M16 9h1M16 13h1" />
				</>
			);
		case 'burn':
			return (
				<>
					<path d="M12 3c1.8 3.7 5 5.3 5 9a5 5 0 0 1-10 0c0-2 .9-3.2 2-4.2 0 1.8.8 2.6 1.3 2.6.1-2.4.6-4.8 1.7-7.4Z" />
					<path d="M12 18c-1.5 0-2.5-1-2.5-2.3 0-1.2.9-1.9 2.5-3.7 1.6 1.8 2.5 2.5 2.5 3.7 0 1.3-1 2.3-2.5 2.3Z" />
				</>
			);
		case 'tools':
			return (
				<>
					<path d="M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5 2.5-2.5Z" />
				</>
			);
		case 'partition':
			return (
				<>
					<rect x="3" y="4" width="18" height="16" rx="2.5" />
					<path d="M3 10h18M9 10v10" />
				</>
			);
		case 'image':
			return (
				<>
					<rect x="3" y="4" width="18" height="16" rx="2.5" />
					<circle cx="8.5" cy="9" r="1.5" />
					<path d="m4 17 5-4 4 3 3-2 4 3" />
				</>
			);
		case 'sliders':
			return (
				<>
					<path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
					<circle cx="16" cy="7" r="2" />
					<circle cx="8" cy="17" r="2" />
				</>
			);
		case 'refresh':
			return (
				<>
					<path d="M20 11a8 8 0 0 0-14.9-3" />
					<path d="M4 4v4h4M4 13a8 8 0 0 0 14.9 3" />
					<path d="M20 20v-4h-4" />
				</>
			);
		case 'disconnect':
			return (
				<>
					<path d="m9 7 6-4M15 17l-6 4M8 12H3M21 12h-5" />
					<path d="m9 8 7 8M15 8l-7 8" />
				</>
			);
		case 'alert':
			return (
				<>
					<path d="M12 3 2.8 19h18.4L12 3Z" />
					<path d="M12 9v4M12 16.5v.1" />
				</>
			);
		case 'file':
			return (
				<>
					<path d="M6 2.5h8l4 4V21.5H6z" />
					<path d="M14 2.5v4h4" />
				</>
			);
		case 'download':
			return (
				<>
					<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5" />
					<path d="M4 20h16" />
				</>
			);
		case 'upload':
			return (
				<>
					<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5" />
					<path d="M4 20h16" />
				</>
			);
		case 'check':
			return (
				<>
					<path d="m4 12.5 5 5L20 6.5" />
				</>
			);
		case 'erase':
			return (
				<>
					<path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14" />
					<path d="M10 11v6M14 11v6" />
				</>
			);
		case 'search':
			return (
				<>
					<circle cx="11" cy="11" r="6.5" />
					<path d="m16 16 4.5 4.5" />
				</>
			);
		case 'plug':
			return (
				<>
					<path d="M8 3v5M16 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4" />
				</>
			);
		case 'close':
			return <path d="m6 6 12 12M18 6 6 18" />;
		case 'shield':
			return (
				<>
					<path d="M12 3 4.5 6v5.5c0 4.5 3 8 7.5 9.5 4.5-1.5 7.5-5 7.5-9.5V6L12 3Z" />
					<path d="m8.5 12 2.3 2.3 4.7-5" />
				</>
			);
	}
}

function parseUnsignedInteger(value: string): number | null {
	if (!/^\d+$/.test(value)) {
		return null;
	}
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) ? parsed : null;
}

function readRangeInputs(
	offsetSector: string,
	lengthMiB: string,
): { ok: true; offset: number; length: number } | { ok: false; error: string } {
	const offset = parseUnsignedInteger(offsetSector);
	if (offset === null) {
		return { ok: false, error: '起始扇区必须是非负整数' };
	}
	const length = parseUnsignedInteger(lengthMiB);
	if (length === null || length <= 0) {
		return { ok: false, error: '长度必须是大于 0 的整数（MiB）' };
	}
	return { ok: true, offset, length };
}

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) {
		return '—';
	}
	if (bytes >= GIB) {
		return `${(bytes / GIB).toFixed(2)} GiB`;
	}
	if (bytes >= MIB) {
		return `${(bytes / MIB).toFixed(1)} MiB`;
	}
	return `${bytes} B`;
}

function formatInteger(value: number): string {
	return new Intl.NumberFormat('zh-CN').format(value);
}

function formatDurationMs(milliseconds: number): string {
	if (milliseconds < 1000) {
		return `${Math.round(milliseconds)} ms`;
	}
	const seconds = milliseconds / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(1)} s`;
	}
	const minutes = Math.floor(seconds / 60);
	return `${minutes} 分 ${Math.round(seconds % 60)} 秒`;
}

function formatClockHz(hz: number): string {
	return hz >= 1_000_000 ? `${hz / 1_000_000} MHz` : `${hz / 1000} kHz`;
}

function lifeDisplay(value: number): string {
	return value > 0 ? `${Math.min(100, value * 10)}%` : '—';
}

function shortHex(value: string, length: number): string {
	if (!value) {
		return '—';
	}
	return value.length > length ? `${value.slice(0, length)}…` : value;
}
