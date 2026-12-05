// Envio por e-mail para o endereço "Send to Kindle" (@kindle.com).
const nodemailer = require('nodemailer');

function transport(s, pass) {
  if (!s.smtpHost || !s.smtpUser || !pass) {
    throw new Error('Configure o servidor SMTP, o usuário e a senha antes de enviar.');
  }
  return nodemailer.createTransport({
    host: s.smtpHost,
    port: Number(s.smtpPort) || 465,
    secure: !!s.smtpSecure,
    auth: { user: s.smtpUser, pass },
  });
}

async function testConnection(s, pass) {
  await transport(s, pass).verify();
  return true;
}

async function sendBook(s, pass, { filePath, fileName, title }) {
  if (!s.kindleEmail) throw new Error('Informe o e-mail do seu Kindle (algo como nome@kindle.com).');
  const t = transport(s, pass);
  await t.sendMail({
    from: s.fromEmail || s.smtpUser,
    to: s.kindleEmail,
    subject: title,
    text: `${title}\n\nEnviado pelo Folium.`,
    attachments: [{ filename: fileName, path: filePath, contentType: 'application/epub+zip' }],
  });
  return true;
}

module.exports = { testConnection, sendBook };
