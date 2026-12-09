// Read-only smoke test: starts the packaged helper and requests device scans.
// It never selects a target, requests elevation, or sends a write command.
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const WebSocket = require('ws');
const asar = require('@electron/asar');

async function smokeTest() {
	const packagePath = path.resolve(process.argv[2] || 'out/Etcher-win32-x64');
	const archive = path.join(packagePath, 'resources', 'app.asar');
	const renderer = asar
		.listPackage(archive)
		.find((name) => /renderer.*main_window.*index\.js$/.test(name));
	const rendererCode =
		renderer &&
		asar.extractFile(archive, renderer.replace(/^[/\\]/, '')).toString('utf8');
	const requiredKeys = [
		'autoFlash.enable',
		'autoFlash.successCount',
		'autoFlash.skipVerification',
		'autoFlash.selected',
		'autoFlash.deviceProgress',
	];
	if (
		!rendererCode ||
		!requiredKeys.every((key) => rendererCode.includes(key))
	) {
		throw new Error('Automatic flashing UI is missing from packaged renderer');
	}
	// Keep both helpers alive until both have delivered their own snapshots.
	let sessionsReady = 0;
	let release;
	const bothReady = new Promise((resolve) => {
		release = resolve;
	});
	const arrived = () => {
		if (++sessionsReady === 2) release();
		return bothReady;
	};
	await Promise.all([scan(packagePath, arrived), scan(packagePath, arrived)]);
	console.log(
		'PASS: packaged multi-device UI and two simultaneous native scanner sessions.',
	);
}

async function scan(packagePath, arrived) {
	const server = net.createServer();
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const port = server.address().port;
	await new Promise((resolve) => server.close(resolve));
	const env = {};
	for (const key of [
		'SystemRoot',
		'WINDIR',
		'TEMP',
		'TMP',
		'PATH',
		'USERPROFILE',
		'APPDATA',
		'LOCALAPPDATA',
		'ProgramFiles',
		'ProgramFiles(x86)',
		'ProgramData',
		'ComSpec',
	]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	Object.assign(env, {
		ETCHER_SERVER_ADDRESS: '127.0.0.1',
		ETCHER_SERVER_PORT: String(port),
		ETCHER_TERMINATE_TIMEOUT: '15000',
	});
	const child = spawn(
		path.join(packagePath, 'resources', 'etcher-util.exe'),
		[],
		{
			env,
			windowsHide: true,
			stdio: ['ignore', 'ignore', 'pipe'],
		},
	);
	let stderr = '';
	child.stderr.on('data', (data) => {
		stderr = (stderr + data.toString()).slice(-10000);
	});
	let socket;
	let heartbeat;
	let retry;
	let deadline;
	let stopped = false;
	try {
		await new Promise((resolve, reject) => {
			let ready = false;
			let snapshots = 0;
			let reported = false;
			deadline = setTimeout(
				() =>
					reject(
						new Error(
							`Packaged scanner timed out (ready=${ready}, snapshots=${snapshots}). ${stderr}`,
						),
					),
				60000,
			);
			child.once('error', reject);
			child.once('exit', (code) =>
				reject(new Error(`Packaged helper exited (${code}). ${stderr}`)),
			);
			const connect = () => {
				if (stopped) return;
				socket = new WebSocket(`ws://127.0.0.1:${port}`);
				let connected = false;
				socket.on('error', () => {
					if (!connected && !stopped) retry = setTimeout(connect, 250);
				});
				socket.on('open', () => {
					connected = true;
					heartbeat = setInterval(() => {
						if (socket.readyState === WebSocket.OPEN)
							socket.send(JSON.stringify({ type: 'heartbeat', payload: {} }));
					}, 1000);
				});
				socket.on('message', (raw) => {
					const event = JSON.parse(raw.toString());
					if (event.type === 'ready')
						socket.send(JSON.stringify({ type: 'ready', payload: {} }));
					if (event.type === 'log' && event.payload === 'Ready ...') {
						setImmediate(() =>
							socket.send(JSON.stringify({ type: 'scan', payload: {} })),
						);
					}
					if (event.type === 'scanner-status') {
						ready = event.payload.ready;
						if (!ready)
							reject(
								new Error(`Packaged scanner reported a failure. ${stderr}`),
							);
					}
					if (event.type === 'drives') snapshots++;
					if (ready && snapshots >= 2 && !reported) {
						reported = true;
						arrived().then(resolve);
					}
				});
			};
			connect();
		});
		console.log(
			'PASS: packaged auto-flash UI present; native helper starts; scanner ready; device snapshots received. No disk writes requested.',
		);
	} finally {
		stopped = true;
		clearTimeout(deadline);
		clearTimeout(retry);
		clearInterval(heartbeat);
		socket?.terminate();
		child.kill();
	}
}

smokeTest().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
