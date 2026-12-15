// CloudFront invokes this function before forwarding through the mTLS origin.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- CloudFront entry point
function handler(event) {
  var request = event.request;
  if (request.headers.host.value.toLowerCase() !== "api.chronote.gg") {
    return { statusCode: 403, statusDescription: "Forbidden" };
  }
  // Replace even a duplicated viewer-supplied header. Cloudflare's own
  // connecting IP is the CloudFront edge, not the viewer.
  request.headers["x-chronote-viewer-ip"] = { value: event.viewer.ip };
  return request;
}
