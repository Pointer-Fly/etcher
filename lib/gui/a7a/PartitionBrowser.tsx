import * as React from 'react';
import type { A7aState } from './service';
import type { DirectoryListing, FileEntry, FilePreview } from './filesystem';
import { storageVolumes, type StorageVolume } from './volumes';

const { useEffect, useRef, useState } = React;
const sizeLabel = (bytes: number) =>
	bytes >= 1024 ** 3
		? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
		: bytes >= 1024 ** 2
			? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
			: `${bytes.toLocaleString()} B`;

export function PartitionBrowser({ state }: { state: A7aState }) {
	const volumes = storageVolumes(state.emmc);
	const [selected, setSelected] = useState<StorageVolume | null>(null);
	const [listing, setListing] = useState<DirectoryListing | null>(null);
	const [preview, setPreview] = useState<FilePreview | null>(null);
	const [message, setMessage] = useState('');
	const [loading, setLoading] = useState(false);
	const [regionsExpanded, setRegionsExpanded] = useState(true);
	const sequence = useRef(0);
	useEffect(() => {
		sequence.current++;
		setSelected(null);
		setListing(null);
		setPreview(null);
		setMessage('');
		setLoading(false);
		setRegionsExpanded(true);
	}, [
		state.emmc?.area.cid,
		state.lastRefresh,
		state.lastFormat?.finishedAt,
		state.speedTest?.finishedAt,
		state.burnResult?.finishedAt,
	]);
	useEffect(
		() => () => {
			sequence.current++;
		},
		[],
	);

	const browse = async (volume: StorageVolume, path: string) => {
		const request = ++sequence.current;
		setSelected(volume);
		setPreview(null);
		setRegionsExpanded(false);
		setListing(null);
		setMessage('');
		setLoading(true);
		try {
			const data = await window.a7a.listFiles(volume.id, path);
			if (request === sequence.current) {
				setListing(data);
			}
		} catch (error) {
			if (request === sequence.current) {
				setMessage(
					String(error instanceof Error ? error.message : error).replace(
						/^Error invoking remote method '[^']+': Error: /,
						'',
					),
				);
			}
		} finally {
			if (request === sequence.current) {
				setLoading(false);
			}
		}
	};
	const accessFile = async (entry: FileEntry, openAfter: boolean) => {
		if (!selected || !listing) {
			return;
		}
		const request = ++sequence.current;
		setMessage('');
		setLoading(true);
		try {
			const filePath = `${listing.path === '/' ? '' : listing.path}/${entry.name}`;
			if (openAfter) {
				const file = await window.a7a.previewFile(selected.id, filePath);
				if (request === sequence.current) {
					setPreview(file);
				}
			} else {
				await window.a7a.exportFile(selected.id, filePath);
			}
		} catch (error) {
			if (request === sequence.current) {
				setMessage(error instanceof Error ? error.message : String(error));
			}
		} finally {
			if (request === sequence.current) {
				setLoading(false);
			}
		}
	};
	const disabled = state.busy || loading;
	return (
		<div className="section-stack partition-page">
			<div className="section-title-row">
				<h2>分区与文件</h2>
				<span className="count-badge">{volumes.length}</span>
			</div>
			{state.emmc?.partitionsError ? (
				<div className="warning-banner">{state.emmc.partitionsError}</div>
			) : null}
			<details
				className="volume-regions"
				open={regionsExpanded}
				onToggle={(event) =>
					setRegionsExpanded((event.currentTarget as HTMLDetailsElement).open)
				}
			>
				<summary>
					存储区域
					{selected ? (
						<span>
							{selected.name} · {sizeLabel(selected.bytes)}
						</span>
					) : null}
				</summary>
				<div className="table-card volume-table">
					<table>
						<thead>
							<tr>
								<th>区域 / 分区</th>
								<th>位置</th>
								<th>起始 LBA</th>
								<th>容量</th>
								<th>访问</th>
								<th />
							</tr>
						</thead>
						<tbody>
							{volumes.map((volume) => (
								<tr
									key={volume.id}
									className={selected?.id === volume.id ? 'selected-row' : ''}
								>
									<td className="strong-cell">{volume.name}</td>
									<td>{volume.region}</td>
									<td className="mono">{volume.firstLba}</td>
									<td className="mono">{sizeLabel(volume.bytes)}</td>
									<td>{volume.access}</td>
									<td>
										<button
											type="button"
											className="btn ghost compact"
											disabled={disabled || !volume.browsable}
											onClick={() => browse(volume, '/')}
											aria-label={`浏览 ${volume.name}`}
										>
											浏览
										</button>
									</td>
								</tr>
							))}
							{!volumes.length ? (
								<tr>
									<td colSpan={6} className="table-empty">
										—
									</td>
								</tr>
							) : null}
						</tbody>
					</table>
				</div>
			</details>
			{selected ? (
				<section className="card file-browser" aria-label="分区文件">
					<header className="file-browser-head">
						<h3>{selected.name}</h3>
						<span className="count-badge">{listing?.filesystem ?? '只读'}</span>
						{state.busy ? (
							<button
								className="btn ghost compact"
								type="button"
								onClick={() => window.a7a.cancel()}
							>
								取消
							</button>
						) : null}
					</header>
					{listing ? (
						<>
							{preview ? (
								<section className="file-preview" aria-label="文件预览">
									<header>
										<strong>{preview.path}</strong>
										<span>
											{sizeLabel(preview.bytes)} · {preview.encoding}
											{preview.truncated ? ' · 前 64 KiB' : ''}
										</span>
										<button
											type="button"
											className="btn ghost compact"
											onClick={() => setPreview(null)}
										>
											关闭预览
										</button>
									</header>
									<pre tabIndex={0}>{preview.content || '（空文件）'}</pre>
								</section>
							) : null}
							<div className="file-path-row">
								<button
									type="button"
									className="btn secondary compact"
									disabled={disabled || listing.path === '/'}
									onClick={() =>
										browse(
											selected,
											listing.path.slice(0, listing.path.lastIndexOf('/')) ||
												'/',
										)
									}
								>
									上一级
								</button>
								<nav className="breadcrumbs" aria-label="目录路径">
									<button
										type="button"
										disabled={disabled}
										onClick={() => browse(selected, '/')}
									>
										/
									</button>
									{listing.path
										.split('/')
										.filter(Boolean)
										.map((part, index, parts) => (
											<button
												key={index}
												type="button"
												disabled={disabled}
												onClick={() =>
													browse(
														selected,
														'/' + parts.slice(0, index + 1).join('/'),
													)
												}
											>
												{part} /
											</button>
										))}
								</nav>
								<button
									type="button"
									className="btn ghost compact"
									disabled={disabled}
									onClick={() => browse(selected, listing.path)}
								>
									刷新
								</button>
							</div>
							<div className="table-card file-table-scroll">
								<table>
									<thead>
										<tr>
											<th>名称</th>
											<th>大小</th>
											<th>修改时间</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{listing.entries.map((entry) => (
											<tr key={entry.name}>
												<td>
													<button
														type="button"
														className={`file-name ${entry.kind}`}
														disabled={
															disabled ||
															!['directory', 'file'].includes(entry.kind)
														}
														onClick={() =>
															entry.kind === 'directory'
																? browse(
																		selected,
																		`${listing.path === '/' ? '' : listing.path}/${entry.name}`,
																	)
																: accessFile(entry, true)
														}
													>
														<span aria-hidden="true">
															{entry.kind === 'directory'
																? '▸'
																: entry.kind === 'link'
																	? '↗'
																	: '·'}
														</span>
														{entry.name}
													</button>
												</td>
												<td className="mono">
													{entry.kind === 'directory'
														? '文件夹'
														: entry.kind === 'link'
															? '符号链接'
															: sizeLabel(entry.size)}
												</td>
												<td>
													{entry.modified
														? new Date(entry.modified).toLocaleString('zh-CN', {
																hour12: false,
															})
														: '—'}
												</td>
												<td>
													{entry.kind === 'file' ? (
														<button
															type="button"
															className="btn ghost compact"
															disabled={disabled}
															onClick={() => accessFile(entry, false)}
														>
															导出
														</button>
													) : null}
												</td>
											</tr>
										))}
										{!listing.entries.length ? (
											<tr>
												<td colSpan={4} className="table-empty">
													此目录为空
												</td>
											</tr>
										) : null}
									</tbody>
								</table>
							</div>
						</>
					) : null}
					{loading ? (
						<p className="file-status" role="status">
							读取中…
						</p>
					) : null}
					{message ? (
						<div className="warning-banner" role="alert">
							{message}
						</div>
					) : null}
				</section>
			) : null}
		</div>
	);
}
