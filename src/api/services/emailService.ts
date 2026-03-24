import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: false,
  auth:
    process.env.SMTP_USER && process.env.SMTP_PASS
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
});

const wrap = (content: string) => `
<div style="font-family:'DM Sans',sans-serif;max-width:600px;margin:0 auto;background:#111827;color:#F9FAFB;border-radius:12px;overflow:hidden">
  <div style="background:linear-gradient(135deg,#F5A623,#6366F1);padding:24px;text-align:center">
    <h1 style="color:#000;margin:0;font-size:24px;font-family:Georgia,serif">MindVault</h1>
  </div>
  <div style="padding:32px">${content}</div>
  <div style="padding:16px;text-align:center;color:#6B7280;font-size:12px">
    © 2025 MindVault · <a href="${process.env.CLIENT_URL}" style="color:#F5A623">mindvault.com</a>
  </div>
</div>`;

const btn = (href: string, text: string, color = '#F5A623', textColor = '#000') =>
  `<a href="${href}" style="display:inline-block;background:${color};color:${textColor};padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;margin-top:16px">${text}</a>`;

export const sendPaymentConfirmation = async (
  user: { email: string; name: string },
  plan: string,
  amount: number,
  reference: string
) => {
  if (!process.env.SMTP_USER) return;
  const dashboardUrl = `${process.env.CLIENT_URL ?? 'http://localhost:5173'}/dashboard/home`;
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: user.email,
    subject: `✅ Payment Confirmed — ${plan} Plan Activated | MindVault`,
    html: wrap(`
      <h2>Hello ${user.name},</h2>
      <p>Your payment was <strong style="color:#10B981">successful</strong>.</p>
      <div style="background:#1F2937;padding:16px;border-radius:8px;margin:16px 0">
        <p><strong>Plan:</strong> ${plan}</p>
        <p><strong>Amount:</strong> $${amount}</p>
        <p><strong>Reference:</strong> ${reference}</p>
        <p><strong>Date:</strong> ${new Date().toLocaleDateString()}</p>
      </div>
      ${btn(dashboardUrl, 'Go to Dashboard')}
    `),
  });
};

export const sendPaymentRejection = async (
  user: { email: string; name: string },
  reference: string,
  reason?: string
) => {
  if (!process.env.SMTP_USER) return;
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: user.email,
    subject: `❌ Paiement non confirmé | MindVault`,
    html: wrap(`
      <h2>Bonjour ${user.name},</h2>
      <p>Nous n'avons pas pu confirmer votre paiement (réf: <strong>${reference}</strong>).</p>
      ${reason ? `<p>Raison: ${reason}</p>` : ''}
      <p>Contactez-nous: <a href="mailto:${process.env.SUPPORT_EMAIL}" style="color:#F5A623">${process.env.SUPPORT_EMAIL}</a></p>
    `),
  });
};

export const sendTeamInvitation = async (
  email: string,
  name: string,
  ownerName: string,
  tempPassword: string
) => {
  if (!process.env.SMTP_USER) return;
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `🎉 Invitation MindVault Enterprise — ${ownerName}`,
    html: wrap(`
      <h2>Bonjour ${name},</h2>
      <p><strong>${ownerName}</strong> vous invite à rejoindre son espace MindVault Enterprise.</p>
      <div style="background:#1F2937;padding:16px;border-radius:8px;margin:16px 0">
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Mot de passe temporaire:</strong> <code style="background:#0A0E1A;padding:4px 8px;border-radius:4px">${tempPassword}</code></p>
      </div>
      ${btn(`${process.env.CLIENT_URL}/login`, 'Se connecter', '#6366F1', '#fff')}
      <p style="color:#9CA3AF;font-size:12px;margin-top:16px">Changez votre mot de passe après la première connexion.</p>
    `),
  });
};

export const sendTaskAssignment = async (
  user: { email: string; name: string },
  task: { title: string; description?: string | null; dueDate?: Date | null; priority: string },
  assignerName: string
) => {
  if (!process.env.SMTP_USER) return;
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: user.email,
    subject: `📋 Nouvelle tâche: ${task.title} | MindVault`,
    html: wrap(`
      <h2>Bonjour ${user.name},</h2>
      <p><strong>${assignerName}</strong> vous a assigné une nouvelle tâche.</p>
      <div style="background:#1F2937;padding:16px;border-radius:8px;margin:16px 0">
        <p><strong>Tâche:</strong> ${task.title}</p>
        ${task.description ? `<p><strong>Description:</strong> ${task.description}</p>` : ''}
        ${task.dueDate ? `<p><strong>Échéance:</strong> ${new Date(task.dueDate).toLocaleDateString('fr-DZ')}</p>` : ''}
        <p><strong>Priorité:</strong> ${task.priority}</p>
      </div>
      ${btn(`${process.env.CLIENT_URL}/dashboard/tasks`, 'Voir mes tâches')}
    `),
  });
};
