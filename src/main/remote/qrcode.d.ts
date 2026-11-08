declare module 'qrcode' {
  interface QRCodeApi {
    toDataURL(text: string, options?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'; margin?: number; width?: number }): Promise<string>
  }
  const QRCode: QRCodeApi
  export default QRCode
}
