export async function up(knex) {
  await knex.schema.createTable('schools', (t) => {
    t.increments('id');
    t.string('name').notNullable();
    t.string('city').notNullable();
  });
  await knex.schema.createTable('courses', (t) => {
    t.increments('id');
    t.integer('school_id').notNullable().references('schools.id');
    t.string('title').notNullable();
    t.integer('seats').notNullable();
    t.enu('level', ['beginner', 'advanced']).notNullable().defaultTo('beginner');
  });
  await knex.schema.createTable('lessons', (t) => {
    t.increments('id');
    t.integer('course_id').notNullable().references('courses.id');
    t.string('title').notNullable();
    t.string('video_id');
    t.integer('seconds');
  });
  await knex.schema.createTable('enrolments', (t) => {
    t.increments('id');
    t.integer('course_id').notNullable().references('courses.id');
    t.string('student_name').notNullable();
    t.string('student_email').notNullable();
    t.enu('status', ['active', 'dropped']).notNullable().defaultTo('active');
  });
}

export async function down(knex) {
  for (const table of ['enrolments', 'lessons', 'courses', 'schools']) await knex.schema.dropTable(table);
}
