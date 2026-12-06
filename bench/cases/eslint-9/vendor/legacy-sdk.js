// Third-party code, kept as shipped. Not linted.
var client = window.SDK || {};
function call(name, args) { return client[name] && client[name].apply(client, args) }
module.exports = { call: call };
