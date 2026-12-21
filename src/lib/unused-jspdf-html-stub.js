// jsPDF's optional `.html()` renderer dynamically imports html2canvas, dompurify
// and canvg. This app never calls `.html()` (the export feature only draws
// plain text and checkbox rectangles), so those three heavy libraries are
// aliased here instead of being bundled — see vite.config.js.
export default function unusedJsPdfHtmlStub() {
  throw new Error('jsPDF.html() is not supported in this build.');
}
