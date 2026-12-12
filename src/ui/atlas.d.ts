declare module '*.atlas' {
  const data: Uint8Array
  export default data
}
declare module '*.relief' {
  const data: Uint8Array<ArrayBuffer>
  export default data
}
