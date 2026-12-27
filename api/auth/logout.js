const { redirect, cookie } = require("./_lib");
module.exports = (req, res) => redirect(res, "/?signed_out=1", [cookie("auth_session", "", 0)]);
