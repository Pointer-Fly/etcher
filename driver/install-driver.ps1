param(
    [switch]$SkuftsOnly
)

$ErrorActionPreference = "Stop"

if (-not $SkuftsOnly) {
    $a7aInf = Join-Path $PSScriptRoot "A7A-Programmer-USB3.inf"
    pnputil.exe /add-driver $a7aInf /install
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}

$certificate = Join-Path $PSScriptRoot "SKUFStools_PID0107_Driver.cer"
$inf = Join-Path $PSScriptRoot "SKUFStools_(Interface_0).inf"
$catalog = Join-Path $PSScriptRoot "SKUFStools_(Interface_0).cat"

foreach ($path in @($certificate, $inf, $catalog)) {
    if (-not (Test-Path -LiteralPath $path)) {
        throw "Missing SKUFStools signed driver file: $path"
    }
}

$x509 = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $certificate
if ($x509.Thumbprint -ne "1448EE87DC43407686FDC0F0014698A0D0F49397") {
    throw "Unexpected SKUFStools driver certificate thumbprint."
}

certutil.exe -addstore -f TrustedPublisher $certificate
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
certutil.exe -addstore -f Root $certificate
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

pnputil.exe /add-driver $inf /install
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
pnputil.exe /scan-devices
exit $LASTEXITCODE
